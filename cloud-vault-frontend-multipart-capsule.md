# Cloud Vault --- Frontend Multipart Upload Integration Capsule

## Goal

Implement the real frontend integration for the existing **Cloud Vault /
Scalable File Storage** backend. Do not rewrite the backend. The
frontend must support authentication, normal upload, multipart upload,
direct-to-S3 uploads with presigned URLs, parallel part uploads,
progress, interruption/cancellation, resume, completion, abort,
download, delete, and expired-JWT handling.

## Existing backend

-   Node.js + Express
-   MySQL
-   Redis
-   AWS S3
-   JWT authentication
-   bcrypt/bcryptjs
-   AWS S3 presigned URLs
-   AWS S3 Multipart Upload
-   node-cron cleanup job

Backend base URL for development:

`http://localhost:3000`

Existing structure:

``` text
scalable-file-storage/
├── scripts/
│   ├── cleanup-multipart.js
│   ├── create-test-file.js
│   ├── parallel-upload.js
│   └── resume-upload.js
├── src/
│   ├── config/
│   │   ├── db.js
│   │   ├── redis.js
│   │   └── s3.js
│   ├── controllers/
│   │   ├── auth.controller.js
│   │   ├── file.controller.js
│   │   └── multipart.controller.js
│   ├── jobs/
│   │   └── multipart-cleanup.job.js
│   ├── middleware/
│   │   ├── auth.middleware.js
│   │   └── upload.middleware.js
│   ├── routes/
│   │   ├── auth.routes.js
│   │   ├── file.routes.js
│   │   └── multipart.routes.js
│   ├── services/
│   │   ├── auth.service.js
│   │   ├── cache.service.js
│   │   └── s3.service.js
│   ├── app.js
│   └── server.js
├── test-files/
├── uploads/
├── .env
├── .gitignore
└── package.json
```

## Authentication

Registration is currently email/password only. There is NO OTP/email
verification, forgot password, refresh token, Google login, or 2FA. Do
not add those.

### Register

`POST /api/auth/register`

Body:

``` json
{
  "name": "Sanket",
  "email": "example@gmail.com",
  "password": "password123"
}
```

Backend validates required fields and minimum password length of 6.
Duplicate email returns 409.

### Login

`POST /api/auth/login`

Body:

``` json
{
  "email": "example@gmail.com",
  "password": "password123"
}
```

Success returns approximately:

``` json
{
  "success": true,
  "message": "Login successful",
  "token": "JWT_TOKEN",
  "user": {
    "id": 2,
    "name": "Sanket",
    "email": "example@gmail.com"
  }
}
```

The JWT contains `userId` and `email` and expires according to
`JWT_EXPIRES_IN`, defaulting to approximately 1 hour.

### Frontend JWT rules

After login, store/manage the returned token in frontend auth state. Use
a centralized API client/interceptor/helper to automatically send:

`Authorization: Bearer <JWT>`

Do NOT use the backend test-script variable `UPLOAD_TOKEN` in the
frontend.

There is no refresh-token API. When a protected API returns 401:

``` text
clear auth state
→ redirect to /login
→ show "Your session has expired. Please log in again."
```

Logout must remove the stored token/auth state.

## Existing file APIs

The backend mounts file routes under `/api/files`.

### Normal upload

`POST /api/files/upload`

-   JWT required
-   `multipart/form-data`
-   field: `file`
-   uses existing upload middleware/controller

Inspect the actual `file.controller.js` before deciding the exact
large-file threshold. Do not invent a threshold if the backend already
defines one.

### List files

`GET /api/files/`

-   JWT required
-   populate the dashboard from the real response
-   never hardcode file rows

### Download

`GET /api/files/:id/download`

-   JWT required
-   backend generates a signed S3 download URL
-   inspect the actual response shape and use it

### Delete

`DELETE /api/files/:id`

-   JWT required
-   after success update/remove the row and refresh file count/storage
    used

## Existing multipart APIs

Multipart routes are mounted under:

`/api/files/multipart`

### 1. Initiate

`POST /api/files/multipart/initiate`

JWT required.

Controller: `initiateUpload`

Conceptual flow:

``` text
frontend file metadata
→ backend
→ CreateMultipartUpload in S3
→ create upload_sessions row
→ return uploadId/key information
```

IMPORTANT: inspect `src/controllers/multipart.controller.js` and use the
exact request/response fields implemented there.

### 2. Generate part URLs

`POST /api/files/multipart/parts`

JWT required.

Controller: `generatePartUrls`

Backend generates presigned S3 URLs for individual parts.

Again, inspect the controller for the exact request and response schema.

### 3. Upload each part directly to S3

Use the returned presigned URL:

``` js
await fetch(presignedUrl, {
  method: "PUT",
  body: file.slice(start, end)
});
```

The browser sends the file part directly to S3:

``` text
Browser → S3
```

not:

``` text
Browser → Node.js → S3
```

Do NOT send the JWT to the presigned S3 PUT unless the signed request
specifically requires it.

### 4. Capture ETag

The S3 response contains an `ETag` header. The existing S3 CORS exposes:

``` json
"ExposeHeaders": ["ETag"]
```

Read it with:

``` js
response.headers.get("ETag")
```

Retain at least:

``` text
partNumber
etag
```

for every successful part.

### 5. Record uploaded part

`POST /api/files/multipart/part`

JWT required.

Controller: `recordUploadedPart`

Conceptually sends:

``` text
uploadId
partNumber
etag
```

BUT inspect the actual controller and use its exact field names/body.

Call this after each successful S3 PUT.

### 6. Progress

`GET /api/files/multipart/progress/:uploadId`

JWT required.

Controller: `getUploadProgress`

Use this for server-side progress synchronization and resume. Inspect
the actual response shape.

### 7. Complete

`POST /api/files/multipart/complete`

JWT required.

Controller: `completeUpload`

Only call after all required parts are successfully uploaded/recorded.

The final part list must include every required part, valid ETags, and
be sorted by part number. Use the exact structure expected by the
existing controller.

### 8. Abort

`POST /api/files/multipart/abort`

JWT required.

Controller: `abortMultipartUploadController`

Backend aborts the S3 multipart upload, marks the session aborted, and
deletes temporary `upload_parts` records.

If backend returns `Upload is already aborted` / 400, handle it
gracefully as an already-cancelled upload rather than showing a fatal
application error.

## Multipart implementation

Create a clean frontend multipart upload service/manager, adapted to the
existing frontend framework.

Suggested responsibilities:

``` text
MultipartUploadManager
├── initiate()
├── calculateParts()
├── generatePartUrls()
├── uploadSinglePart()
├── uploadPartsInParallel()
├── recordPart()
├── getProgress()
├── resume()
├── complete()
└── abort()
```

Use controlled concurrency. The existing backend test used:

``` text
50 MB file
5 MB chunks
10 parts
5 concurrent uploads
```

Use a configurable default such as 5 concurrent part uploads unless the
existing frontend/backend configuration says otherwise.

Do not upload all parts simultaneously.

## Chunking

Use:

``` js
file.slice(start, end)
```

Calculate the number of parts dynamically. Never hardcode 10 parts.

Example:

``` text
50 MB
5 MB chunks
→ 10 parts
```

## Parallel upload

Use a worker/queue model:

``` text
Worker 1 → part 1
Worker 2 → part 2
Worker 3 → part 3
Worker 4 → part 4
Worker 5 → part 5

when one finishes → next missing part
```

After every successful S3 PUT:

1.  capture ETag
2.  record part through backend
3.  update UI progress

## Progress UI

Show real progress, not fake timers.

Example:

``` text
Uploading large-test.bin

████████████░░░░░░░░ 60%

6 / 10 parts
30 MB / 50 MB
```

Maintain state similar to:

``` js
{
  uploadId,
  fileName,
  fileSize,
  totalParts,
  completedParts,
  uploadedBytes,
  status,
  error
}
```

Possible statuses:

``` text
pending
initiating
uploading
interrupted
completing
completed
aborting
aborted
failed
```

## Interruption / cancel

The upload UI must have a Cancel button.

Use `AbortController` for active S3 requests where possible.

On cancel:

``` text
abort active browser requests
→ call POST /api/files/multipart/abort
→ update UI to aborted
→ do not call complete
```

Handle races safely if a part finishes around the same time as
cancellation.

## Resume

This is a core requirement.

The existing backend was successfully tested like this:

``` text
50 MB
10 parts
5 MB each

uploaded:
1,2,3,4,5

interrupted

resume:
detect 1,2,3,4,5 already uploaded
upload only 6,7,8,9,10
complete
```

Frontend resume algorithm:

``` text
1. Identify upload session
2. Call GET /progress/:uploadId
3. Read already uploaded parts
4. Determine missing parts
5. Generate/retrieve URLs needed for missing parts
6. Upload ONLY missing parts
7. Record missing parts
8. Get final part list
9. Complete
```

Do NOT re-upload already completed parts.

If the browser is refreshed, the original `File` object cannot survive
refresh. If the user must select the same file again, provide a clear
UI:

``` text
Interrupted Upload

large-test.bin
5 / 10 parts already uploaded

Select the same file to continue

[ Choose File & Resume ]
```

Do not falsely claim that a file can resume without the original file
data.

## Retry handling

For transient individual part failures:

-   maximum about 3 retries
-   exponential backoff
-   do not retry 401 indefinitely
-   show useful error state

Suggested:

``` text
attempt 1 → wait 500 ms
attempt 2 → wait 1000 ms
attempt 3 → wait 2000 ms
```

## Dashboard UI

Preserve the existing Cloud Vault design:

-   light/white background
-   purple/indigo accent
-   clean SaaS appearance
-   rounded cards
-   sidebar with My Files
-   Dashboard heading
-   Total Files
-   Storage Used
-   Account Tier
-   Upload File button
-   Search
-   File type filter
-   Date sorting
-   File table

After successful upload:

``` text
complete
→ GET /api/files/
→ update file list
→ update total files
→ update storage used
```

Do not require a full page reload.

## Upload modal

Build a real upload modal/drawer:

``` text
Upload File

Drag & drop file here
or
[ Choose File ]

large-test.bin
50 MB

Uploading...
██████████████░░░░░░ 70%

7 / 10 parts

[ Cancel Upload ]
```

Completion:

``` text
✓ Upload completed

large-test.bin
50 MB

[ Done ]
```

Interrupted:

``` text
Upload Interrupted

large-test.bin
5 / 10 parts uploaded

Your upload can be resumed.

[ Resume ] [ Cancel ]
```

## Dashboard file actions

Download:

``` text
GET /api/files/:id/download
```

Delete:

``` text
DELETE /api/files/:id
```

Use confirmation before deletion.

Search/filter/sort can be client-side if the backend only exposes the
file-list API. Do not invent search APIs.

## Database knowledge

Relevant tables:

### users

``` text
id
name
email
password_hash
```

### files

Known fields:

``` text
id
user_id
file_name
file_size
mime_type
s3_key
status
```

### upload_sessions

Known fields:

``` text
id
user_id
upload_id
file_name
file_size
total_parts
status
created_at
updated_at
```

Statuses observed:

``` text
initiated
uploading
completed
aborted
```

### upload_parts

Known fields:

``` text
upload_session_id
part_number
etag
status
```

Successful parts use:

``` text
status = uploaded
```

## Multipart lifecycle

Successful:

``` text
upload_sessions: initiated
→ uploading
→ upload_parts recorded
→ S3 CompleteMultipartUpload
→ upload_sessions: completed
→ files row: completed
```

Aborted:

``` text
initiated/uploading
→ S3 AbortMultipartUpload
→ session = aborted
→ upload_parts deleted
```

## Cleanup job

Backend already contains automatic cleanup:

``` text
src/jobs/multipart-cleanup.job.js
scripts/cleanup-multipart.js
```

Runs every hour.

Old `initiated` / `uploading` sessions older than
`MULTIPART_CLEANUP_HOURS` (default about 1 hour) are:

``` text
aborted in S3
→ session marked aborted
→ upload_parts deleted
```

Frontend does not implement cleanup. It only needs to gracefully handle
an upload session that has already been cleaned up/aborted.

## S3 CORS

Current working development CORS includes:

``` json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["PUT", "GET", "HEAD", "POST", "DELETE"],
    "AllowedOrigins": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

Do not break this. `AllowedOrigins: ["*"]` is development configuration;
production should restrict it to the deployed frontend origin.

## Security rules

Never expose these in frontend:

``` text
AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY
JWT_SECRET
DB_PASSWORD
Redis credentials
```

The frontend communicates with the backend using JWT and communicates
with S3 using presigned URLs.

No AWS SDK credentials in frontend.

No `UPLOAD_TOKEN` in frontend.

## Backend source of truth rule

Before implementing API integration, inspect these existing backend
files:

``` text
src/controllers/multipart.controller.js
src/controllers/file.controller.js
src/routes/multipart.routes.js
src/routes/file.routes.js
src/services/s3.service.js
src/middleware/auth.middleware.js
```

The actual backend code is the final source of truth for:

-   exact request field names
-   exact response fields
-   exact multipart threshold
-   exact part URL response
-   exact progress response
-   exact record-part request
-   exact completion request
-   exact abort request

Do not invent payloads.

Do not rewrite working backend logic unless absolutely necessary.

## Existing successful test

The backend has already successfully completed this exact
multipart/resume scenario:

``` text
File: large-test.bin
Size: 50 MB
Chunk size: 5 MB
Parts: 10
Concurrency: 5

Initial:
parts 1–5 uploaded

Interrupted

Resume:
parts 6–10 uploaded

Final:
10 / 10
multipart completed
```

The original and resumed final files were checked with MD5 and had the
same hash:

``` text
7b855c743117d21e4d1b54f196183387
```

This proves the backend multipart/resume implementation is working. The
frontend must preserve this behavior.

## Required frontend architecture

Adapt to the existing frontend framework, but aim for separation similar
to:

``` text
src/
├── api/
│   ├── client
│   ├── authApi
│   ├── filesApi
│   └── multipartApi
├── services/
│   ├── authService
│   └── multipartUploadService
├── components/
│   ├── UploadModal
│   ├── UploadProgress
│   ├── ResumeUploadDialog
│   ├── DeleteConfirmDialog
│   └── FileTable
└── pages/
    ├── Login
    ├── Register
    └── Dashboard
```

Adapt names to the actual frontend project instead of blindly creating
duplicate architecture.

## Final end-to-end workflow

The browser must support:

``` text
Register
↓
Login
↓
Receive JWT
↓
Dashboard
↓
Choose file
↓
Small file → normal upload
Large file → multipart
↓
Initiate
↓
Generate presigned URLs
↓
Split file
↓
Parallel PUTs directly to S3
↓
Capture ETags
↓
Record parts
↓
Show real progress
↓
Cancel/interruption
↓
Resume missing parts only
↓
Complete multipart upload
↓
Refresh dashboard
↓
Download
↓
Delete
```

## Testing checklist

Actually test, do not merely mock:

-   [ ] Register
-   [ ] Login
-   [ ] JWT persistence
-   [ ] Protected routes
-   [ ] Logout
-   [ ] Expired JWT → login
-   [ ] Normal small-file upload
-   [ ] Large multipart upload
-   [ ] Real S3 direct PUT
-   [ ] ETag capture
-   [ ] Part recording
-   [ ] Parallel upload
-   [ ] Progress display
-   [ ] Interrupt/cancel
-   [ ] Resume
-   [ ] Missing-part-only upload
-   [ ] Complete
-   [ ] Abort
-   [ ] Download
-   [ ] Delete
-   [ ] Dashboard refresh
-   [ ] Error/retry handling

## Final deliverable

Do not stop at UI mockups. Implement a real connected frontend.

At the end report:

1.  Files created/modified
2.  API integration completed
3.  Authentication handling
4.  Multipart upload architecture
5.  Parallel upload implementation
6.  Progress implementation
7.  Resume implementation
8.  Abort implementation
9.  Any backend changes, only if absolutely necessary
10. Frontend environment variable required for API base URL
11. Actual tests performed and their results

## Critical instruction

Build on the existing backend exactly as it works today.

Do not add OTP. Do not add refresh tokens. Do not use `UPLOAD_TOKEN` in
frontend. Do not expose AWS credentials. Do not fake progress. Do not
hardcode files. Do not hardcode upload IDs/user IDs. Do not invent APIs.
Do not rewrite the multipart backend.

Make the Cloud Vault frontend a polished, real client for the existing
backend.
