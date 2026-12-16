## Documentation

You can see below the API reference of this module.

### `findPackages(username, packageName)` <sup><small><kbd>function</kbd></small></sup>

Finds the public npm packages maintained by a user. When a package name is provided, it checks that the user maintains it.

#### Params
- **String** `username`: The npm username.
- **String** `packageName`: An optional package name.

#### Return
- **Promise\<Array>** The package names.

### `packageBatches(names)` <sup><small><kbd>function</kbd></small></sup>

Groups package names into batches for the npm bulk downloads queries. Scoped packages are not supported by bulk queries, so each one gets its own batch.

#### Params
- **Array** `names`: The package names.

#### Return
- **Array** An array of arrays of package names.

### `historyPeriods(end)` <sup><small><kbd>function</kbd></small></sup>

Splits the npm download history (starting with 2015-01-10) into periods of at most 365 days, the longest range the Downloads API accepts.

#### Params
- **String** `end`: The last day (`YYYY-MM-DD`).

#### Return
- **Array** An array of `[start, end]` date pairs.

### `getDownloads(names, period, onProgress)` <sup><small><kbd>function</kbd></small></sup>

Fetches the download counts of a batch of packages for a period.

#### Params
- **Array** `names`: The package names.
- **Array** `period`: The `[start, end]` date pair.
- **Function** `onProgress`: An optional function called with status messages.

#### Return
- **Promise\<Array>** The download counts, in the order of the names.

### `npmMaintainerStats(username, options)` <sup><small><kbd>function</kbd></small></sup>

Ranks the public npm packages maintained by a user by their downloads over the latest seven available days, and sums the historical downloads (starting with 2015-01-10).

#### Params
- **String** `username`: The npm username.
- **Object** `options`: An object containing the following fields:

 - `package` (String): Only check this package (the user must be one of its maintainers).
 - `onProgress` (Function): A function called with progress messages.
 - `onPackages` (Function): A function called with the package names before the downloads are fetched. Throwing an error there cancels the request.

#### Return
- **Promise\<Object>** An object containing:

 - `username` (String): The npm username.
 - `packages` (Array): The packages (`{ name, weekly, total }`), sorted by the weekly downloads (descending).
 - `weekly` (Number): The sum of the weekly downloads.
 - `total` (Number): The sum of the historical downloads.
 - `week` (Object): The weekly period (`{ start, end }`, UTC dates).
 - `history` (Object): The historical period (`{ start, end }`, UTC dates).

