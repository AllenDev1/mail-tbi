// Local Android builds on Windows: React Native's C++ build writes object files under paths
// longer than 260 characters, which the Ninja of the SDK's default CMake (3.22) cannot open
// even with Windows long paths turned on. CMake 3.31 ships a Ninja that can. Only applied when
// prebuilding on Windows; EAS and macOS builds keep the default.
const { withAppBuildGradle } = require('expo/config-plugins')

module.exports = function withWindowsCmake(config, { version = '3.31.6' } = {}) {
  return withAppBuildGradle(config, (cfg) => {
    if (process.platform !== 'win32' || cfg.modResults.contents.includes('externalNativeBuild')) return cfg
    cfg.modResults.contents = cfg.modResults.contents.replace(/^android\s*\{/m, (m) =>
      `${m}\n    externalNativeBuild {\n        cmake {\n            version "${version}"\n        }\n    }\n`)
    return cfg
  })
}
