"use strict";

const { setTimeout: delay } = require("timers/promises")

// Constants
const REGISTRY = "https://registry.npmjs.org"
const DOWNLOADS_API = "https://api.npmjs.org/downloads/point"
const HISTORY_START = "2015-01-10"
const DAY = 86400000
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i
const PACKAGE_PATTERN = /^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i
const CONCURRENCY = 6

let nextDownloadRequest = 0

// Fetches a JSON resource, retrying on network errors, rate limits (HTTP 429)
// and server errors. Downloads API requests are spaced out to respect its rate limit.
async function getJson(url, onProgress = () => {}) {
    for (let attempt = 0; ; attempt++) {
        if (url.startsWith(DOWNLOADS_API)) {
            while (nextDownloadRequest > Date.now()) {
                await delay(nextDownloadRequest - Date.now())
            }
            nextDownloadRequest = Date.now() + 1100
        }

        let response
        try {
            response = await fetch(url, { signal: AbortSignal.timeout(20000) })
        } catch (error) {
            if (attempt >= 3) {
                throw new Error(`Could not reach ${url}: ${error.message}`)
            }
        }

        if (response && response.ok) {
            return response.json()
        }

        if (response) {
            const retryable = response.status === 429 || response.status >= 500
            if (!retryable || attempt >= 3) {
                const body = await response.json().catch(() => null)
                throw new Error(`${(body && body.error) || new URL(url).hostname} (HTTP ${response.status})`)
            }
        }

        const retryAfter = response ? response.headers.get("retry-after") : null
        if (response && response.body) {
            await response.body.cancel()
        }
        const wait = /^\d+$/.test(retryAfter || "")
            ? Number(retryAfter) * 1000
            : Date.parse(retryAfter) - Date.now()
        const isRateLimited = !!response && response.status === 429
        const retryDelay = Math.max(
            (isRateLimited ? 60000 : 500) * 2 ** attempt
          , Number.isFinite(wait) ? wait : 0
        )
        if (isRateLimited && url.startsWith(DOWNLOADS_API)) {
            const resumeAt = Date.now() + retryDelay
            if (resumeAt > nextDownloadRequest) {
                onProgress(`npm rate limit reached. Retrying in ${Math.ceil(retryDelay / 1000)}s…`)
                nextDownloadRequest = resumeAt
            }
        } else {
            await delay(retryDelay)
        }
    }
}

/**
 * findPackages
 * Finds the public npm packages maintained by a user. When a package name
 * is provided, it checks that the user maintains it.
 *
 * @name findPackages
 * @function
 * @param {String} username The npm username.
 * @param {String} packageName An optional package name.
 * @return {Promise<Array>} The package names.
 */
async function findPackages(username, packageName) {
    username = username.toLowerCase()
    if (packageName) {
        const metadata = await getJson(`${REGISTRY}/${encodeURIComponent(packageName)}`)
        const maintainers = metadata.maintainers || []
        if (!maintainers.some(({ name }) => name.toLowerCase() === username)) {
            throw new Error(`${username} is not listed as a maintainer of ${packageName}.`)
        }
        return [metadata.name]
    }

    const names = new Set()
    let offset = 0
    while (true) {
        const query = new URLSearchParams({
            text: `maintainer:${username}`
          , size: "250"
          , from: String(offset)
        })
        const { objects, total } = await getJson(`${REGISTRY}/-/v1/search?${query}`)
        for (const { package: entry } of objects) {
            names.add(entry.name)
        }
        offset += objects.length
        if (offset >= total) {
            break
        }
        if (!objects.length) {
            throw new Error("npm search ended before all packages were returned.")
        }
    }
    return [...names]
}

/**
 * packageBatches
 * Groups package names into batches for the npm bulk downloads queries.
 * Scoped packages are not supported by bulk queries, so each one gets its
 * own batch.
 *
 * @name packageBatches
 * @function
 * @param {Array} names The package names.
 * @return {Array} An array of arrays of package names.
 */
function packageBatches(names) {
    const batches = []
    let batch = []
    let length = 0
    for (const name of names) {
        // npm accepts bulk queries for unscoped packages only.
        if (name.startsWith("@")) {
            batches.push([name])
            continue
        }

        const encodedLength = encodeURIComponent(name).length + 1
        if (batch.length === 128 || length + encodedLength > 1500) {
            batches.push(batch)
            batch = []
            length = 0
        }
        batch.push(name)
        length += encodedLength
    }
    if (batch.length) {
        batches.push(batch)
    }
    return batches
}

/**
 * historyPeriods
 * Splits the npm download history (starting with 2015-01-10) into periods
 * of at most 365 days, the longest range the Downloads API accepts.
 *
 * @name historyPeriods
 * @function
 * @param {String} end The last day (`YYYY-MM-DD`).
 * @return {Array} An array of `[start, end]` date pairs.
 */
function historyPeriods(end) {
    const periods = []
    const lastDay = Date.parse(end)
    const date = timestamp => new Date(timestamp).toISOString().slice(0, 10)
    for (let start = Date.parse(HISTORY_START); start <= lastDay; start += 365 * DAY) {
        periods.push([date(start), date(Math.min(start + 364 * DAY, lastDay))])
    }
    return periods
}

/**
 * getDownloads
 * Fetches the download counts of a batch of packages for a period.
 *
 * @name getDownloads
 * @function
 * @param {Array} names The package names.
 * @param {Array} period The `[start, end]` date pair.
 * @param {Function} onProgress An optional function called with status messages.
 * @return {Promise<Array>} The download counts, in the order of the names.
 */
async function getDownloads(names, [start, end], onProgress) {
    const path = names.map(encodeURIComponent).join(",")
    const result = await getJson(`${DOWNLOADS_API}/${start}:${end}/${path}`, onProgress)
    return names.map(name => {
        const entry = names.length === 1 ? result : result[name]
        if (!entry || entry.package !== name || !Number.isSafeInteger(entry.downloads)
            || entry.downloads < 0 || entry.start !== start || entry.end !== end) {
            throw new Error(`Incomplete download data for ${name} (${start} to ${end}).`)
        }
        return entry.downloads
    })
}

async function forEachConcurrent(tasks, run) {
    const queue = tasks.values()
    const workers = Array.from({ length: Math.min(tasks.length, CONCURRENCY) }, async () => {
        for (const task of queue) {
            await run(task)
        }
    })
    await Promise.all(workers)
}

/**
 * npmMaintainerStats
 * Ranks the public npm packages maintained by a user by their downloads
 * over the latest seven available days, and sums the historical downloads
 * (starting with 2015-01-10).
 *
 * @name npmMaintainerStats
 * @function
 * @param {String} username The npm username.
 * @param {Object} options An object containing the following fields:
 *
 *  - `package` (String): Only check this package (the user must be one of its maintainers).
 *  - `onProgress` (Function): A function called with progress messages.
 *  - `onPackages` (Function): A function called with the package names before
 *    the downloads are fetched. Throwing an error there cancels the request.
 *
 * @return {Promise<Object>} An object containing:
 *
 *  - `username` (String): The npm username.
 *  - `packages` (Array): The packages (`{ name, weekly, total }`), sorted by the weekly downloads (descending).
 *  - `weekly` (Number): The sum of the weekly downloads.
 *  - `total` (Number): The sum of the historical downloads.
 *  - `week` (Object): The weekly period (`{ start, end }`, UTC dates).
 *  - `history` (Object): The historical period (`{ start, end }`, UTC dates).
 */
async function npmMaintainerStats(username, options = {}) {
    const packageName = options.package
    const onProgress = options.onProgress || (() => {})

    if (typeof username !== "string" || !USERNAME_PATTERN.test(username)) {
        throw new Error(`Invalid npm username: ${username}`)
    }
    if (packageName !== undefined && !PACKAGE_PATTERN.test(packageName)) {
        throw new Error(`Invalid package name: ${packageName}`)
    }

    const names = await findPackages(username, packageName)
    if (options.onPackages) {
        await options.onPackages(names)
    }
    const week = names.length ? await getJson(`${DOWNLOADS_API}/last-week`, onProgress) : null
    const rows = new Map(names.map(name => [name, { name, weekly: 0, total: 0 }]))

    if (names.length > 1) {
        onProgress(`Fetching download stats for ${names.length} packages…`)
    }

    if (names.length) {
        const batches = packageBatches(names)
        const periods = historyPeriods(week.end)
        const tasks = batches.flatMap(batch => [
            { batch, period: [week.start, week.end], field: "weekly" }
          , ...periods.map(period => ({ batch, period, field: "total" }))
        ])
        let completed = 0
        await forEachConcurrent(tasks, async ({ batch, period, field }) => {
            const counts = await getDownloads(batch, period, onProgress)
            batch.forEach((name, index) => {
                rows.get(name)[field] += counts[index]
            })
            completed++
            if (completed % 25 === 0 && completed < tasks.length) {
                onProgress(`Fetched ${completed} of ${tasks.length} download requests…`)
            }
        })
    }

    const packages = [...rows.values()].sort(
        (a, b) => b.weekly - a.weekly || a.name.localeCompare(b.name)
    )

    return {
        username
      , packages
      , weekly: packages.reduce((sum, row) => sum + row.weekly, 0)
      , total: packages.reduce((sum, row) => sum + row.total, 0)
      , week: week && { start: week.start, end: week.end }
      , history: week && { start: HISTORY_START, end: week.end }
    }
}

npmMaintainerStats.findPackages = findPackages
npmMaintainerStats.packageBatches = packageBatches
npmMaintainerStats.historyPeriods = historyPeriods
npmMaintainerStats.getDownloads = getDownloads
npmMaintainerStats.HISTORY_START = HISTORY_START
npmMaintainerStats.USERNAME_PATTERN = USERNAME_PATTERN
npmMaintainerStats.PACKAGE_PATTERN = PACKAGE_PATTERN

module.exports = npmMaintainerStats
