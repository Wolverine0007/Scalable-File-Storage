const { S3Client, PutBucketCorsCommand } = require("@aws-sdk/client-s3");
require("dotenv").config();

// Ensure the S3 client is configured with the same credentials
const s3 = new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

const corsConfiguration = {
    CORSRules: [
        {
            AllowedHeaders: ["*"],
            AllowedMethods: ["PUT", "GET", "HEAD", "POST", "DELETE"],
            // Allow requests from localhost origins (Vite dev server)
            AllowedOrigins: ["http://localhost:5173", "http://127.0.0.1:5173", "*"],
            // Expose ETag so the frontend can read S3 ETags to complete uploads
            ExposeHeaders: ["ETag"],
            MaxAgeSeconds: 3000
        }
    ]
};

async function configureS3Cors() {
    const bucketName = process.env.AWS_S3_BUCKET;
    console.log(`Setting CORS on bucket: ${bucketName}...`);
    try {
        const command = new PutBucketCorsCommand({
            Bucket: bucketName,
            CORSConfiguration: corsConfiguration
        });
        await s3.send(command);
        console.log("CORS configuration applied successfully to S3 bucket!");
    } catch (error) {
        console.error("Failed to set S3 CORS policy:", error);
    }
}

configureS3Cors();
