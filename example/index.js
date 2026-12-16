"use strict";

const npmMaintainerStats = require("../lib");

// Rank the packages maintained by ionicabizau by their weekly downloads
npmMaintainerStats("ionicabizau", {
    onProgress: message => console.error(message)
}).then(stats => {
    console.log(`${stats.username} maintains ${stats.packages.length} packages.`);
    console.log(`Weekly downloads (${stats.week.start} - ${stats.week.end}): ${stats.weekly}`);
    console.log(`Historical downloads (since ${stats.history.start}): ${stats.total}`);
    console.log("Top 5 packages:");
    stats.packages.slice(0, 5).forEach(({ name, weekly, total }) => {
        console.log(` - ${name}: ${weekly} this week, ${total} in total`);
    });
}).catch(console.error);
