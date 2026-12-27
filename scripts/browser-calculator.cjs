const path = require("node:path");

module.exports = {name:"browser-calculator",setup(build) {
    build.onResolve({filter:/^\.\/calculatorEngine$/}, () => ({path:path.resolve(__dirname,"../src/browser/engine.js")}));
}};
