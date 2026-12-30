import {startWhiteboard} from "./background.mjs";
import {personalRecognize} from "./personal-recognition.js";
import {encryptRecognitionDiagnostic} from "./diagnostic-encryption.js";

startWhiteboard(personalRecognize,encryptRecognitionDiagnostic);
