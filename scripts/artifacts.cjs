const os = require('node:os');
const path = require('node:path');

module.exports = path.resolve(process.env.ANNOTATION_ARTIFACTS ||
    (process.platform === 'win32' ? 'D:/Artifacts/AnnotationCapture' :
        path.join(os.homedir(), 'Library', 'Caches', 'AnnotationCapture', 'build')));
