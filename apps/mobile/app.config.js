// Adds to app.json what depends on files kept out of the repository.
const fs = require('fs')
const path = require('path')

module.exports = ({ config }) => {
  // Android push notifications need the app registered with Firebase. Put the
  // google-services.json from the Firebase console next to this file, or point
  // GOOGLE_SERVICES_JSON at it (an EAS file environment variable). Without it the
  // app builds as before and the Notifications setting says they are not set up.
  const file = process.env.GOOGLE_SERVICES_JSON || path.join(__dirname, 'google-services.json')
  if (fs.existsSync(file)) {
    config.android = { ...config.android, googleServicesFile: file }
  }
  return config
}
