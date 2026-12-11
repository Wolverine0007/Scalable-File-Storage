const express = require("express");

const upload = require("../middleware/upload.middleware");

const authenticateToken =
    require("../middleware/auth.middleware");

const {
    uploadSingleFile,
    presignSingleUpload,
    confirmSingleUpload,
    getUserFiles,
    downloadFile,
    deleteUserFile
} = require("../controllers/file.controller");

const router = express.Router();


// Presigned URL for direct-to-S3 small file upload
router.post(
    "/presign",
    authenticateToken,
    presignSingleUpload
);

// Confirm direct-to-S3 small file upload
router.post(
    "/confirm",
    authenticateToken,
    confirmSingleUpload
);

// Single file upload (legacy server-proxied fallback)
router.post(
    "/upload",
    authenticateToken,
    upload.single("file"),
    uploadSingleFile
);


// Get user's files
router.get(
    "/",
    authenticateToken,
    getUserFiles
);


// Download file
router.get(
    "/:id/download",
    authenticateToken,
    downloadFile
);


// Delete file
router.delete(
    "/:id",
    authenticateToken,
    deleteUserFile
);


module.exports = router;