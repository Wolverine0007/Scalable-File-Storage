const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const db = require("../config/db");

const PASSWORD_RESET_EXPIRY_MINUTES = Number(process.env.PASSWORD_RESET_EXPIRES_MINUTES || 15);
let ensureResetTablePromise = null;

async function ensurePasswordResetTable() {
    if (!ensureResetTablePromise) {
        ensureResetTablePromise = db.execute(`
            CREATE TABLE IF NOT EXISTS password_reset_tokens (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                token_hash VARCHAR(64) NOT NULL,
                expires_at DATETIME NOT NULL,
                used_at DATETIME NULL DEFAULT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_token_hash (token_hash),
                INDEX idx_user_id (user_id),
                INDEX idx_expires_at (expires_at)
            )
        `).catch((err) => {
            ensureResetTablePromise = null;
            throw err;
        });
    }
    await ensureResetTablePromise;
}

function hashResetToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

async function registerUser(name, email, password) {
    // Check if email already exists
    const [existingUsers] = await db.execute(
        "SELECT id FROM users WHERE email = ?",
        [email]
    );

    if (existingUsers.length > 0) {
        throw new Error("Email already registered");
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 12);

    // Insert user
    const [result] = await db.execute(
        `INSERT INTO users
        (name, email, password_hash)
        VALUES (?, ?, ?)`,
        [name, email, passwordHash]
    );

    return {
        id: result.insertId,
        name,
        email
    };
}

async function loginUser(email, password) {
    const [users] = await db.execute(
        `SELECT id, name, email, password_hash
         FROM users
         WHERE email = ?`,
        [email]
    );

    if (users.length === 0) {
        throw new Error("Invalid email or password");
    }

    const user = users[0];

    const passwordMatch = await bcrypt.compare(
        password,
        user.password_hash
    );

    if (!passwordMatch) {
        throw new Error("Invalid email or password");
    }

    const accessToken = jwt.sign(
        {
            userId: user.id,
            email: user.email
        },
        process.env.JWT_SECRET,
        {
            expiresIn: process.env.JWT_EXPIRES_IN || "15m"
        }
    );

    const refreshToken = jwt.sign(
        {
            userId: user.id,
            email: user.email
        },
        process.env.JWT_REFRESH_SECRET,
        {
            expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d"
        }
    );

    // Calculate expiration date for DB storage
    const refreshExpiresIn = process.env.JWT_REFRESH_EXPIRES_IN || "7d";
    let days = 7;
    const match = refreshExpiresIn.match(/^(\d+)d$/);
    if (match) {
        days = parseInt(match[1], 10);
    }
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + days);

    // Delete expired refresh tokens for this user to keep DB clean
    await db.execute(
        "DELETE FROM refresh_tokens WHERE user_id = ? AND expires_at < NOW()",
        [user.id]
    );

    // Store new refresh token
    await db.execute(
        `INSERT INTO refresh_tokens (user_id, token, expires_at)
         VALUES (?, ?, ?)`,
        [user.id, refreshToken, expiresAt]
    );

    return {
        accessToken,
        refreshToken,
        token: accessToken, // for backwards compatibility
        user: {
            id: user.id,
            name: user.name,
            email: user.email
        }
    };
}

async function refreshUserToken(token) {
    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_REFRESH_SECRET);
    } catch (error) {
        throw new Error("Invalid or expired refresh token");
    }

    const [rows] = await db.execute(
        `SELECT id, user_id FROM refresh_tokens
         WHERE token = ? AND expires_at > NOW()`,
        [token]
    );

    if (rows.length === 0) {
        throw new Error("Invalid or expired refresh token");
    }

    const { user_id } = rows[0];

    const [users] = await db.execute(
        `SELECT id, name, email FROM users WHERE id = ?`,
        [user_id]
    );

    if (users.length === 0) {
        throw new Error("User not found");
    }

    const user = users[0];

    // Rotate token: delete old one
    await db.execute(
        `DELETE FROM refresh_tokens WHERE id = ?`,
        [rows[0].id]
    );

    // Generate new access and refresh tokens
    const newAccessToken = jwt.sign(
        { userId: user.id, email: user.email },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES_IN || "15m" }
    );

    const newRefreshToken = jwt.sign(
        { userId: user.id, email: user.email },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d" }
    );

    const refreshExpiresIn = process.env.JWT_REFRESH_EXPIRES_IN || "7d";
    let days = 7;
    const match = refreshExpiresIn.match(/^(\d+)d$/);
    if (match) {
        days = parseInt(match[1], 10);
    }
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + days);

    await db.execute(
        `INSERT INTO refresh_tokens (user_id, token, expires_at)
         VALUES (?, ?, ?)`,
        [user.id, newRefreshToken, expiresAt]
    );

    return {
        accessToken: newAccessToken,
        refreshToken: newRefreshToken,
        user: {
            id: user.id,
            name: user.name,
            email: user.email
        }
    };
}

async function logoutUser(token) {
    await db.execute(
        `DELETE FROM refresh_tokens WHERE token = ?`,
        [token]
    );
}

async function requestPasswordReset(email, frontendBaseUrl) {
    await ensurePasswordResetTable();

    const normalizedEmail = email.trim();
    const [users] = await db.execute(
        `SELECT id, name, email FROM users WHERE email = ?`,
        [normalizedEmail]
    );

    if (users.length === 0) {
        return { sent: false };
    }

    const user = users[0];
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashResetToken(rawToken);
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_EXPIRY_MINUTES * 60 * 1000);

    // Clean expired tokens and invalidate prior unused reset tokens for this user
    await db.execute(
        `DELETE FROM password_reset_tokens WHERE user_id = ? OR expires_at < NOW()`,
        [user.id]
    );

    await db.execute(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES (?, ?, ?)`,
        [user.id, tokenHash, expiresAt]
    );

    const baseUrl = (frontendBaseUrl || process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, "");
    const resetUrl = `${baseUrl}/reset-password?token=${rawToken}`;

    console.log(`[Password Reset] User ${user.email} reset link (valid ${PASSWORD_RESET_EXPIRY_MINUTES}m): ${resetUrl}`);

    return {
        sent: true,
        resetUrl
    };
}

async function resetUserPassword(token, newPassword) {
    await ensurePasswordResetTable();

    const tokenHash = hashResetToken(token.trim());
    const [rows] = await db.execute(
        `SELECT id, user_id
         FROM password_reset_tokens
         WHERE token_hash = ?
           AND used_at IS NULL
           AND expires_at > NOW()
         LIMIT 1`,
        [tokenHash]
    );

    if (rows.length === 0) {
        throw new Error("Invalid or expired password reset token");
    }

    const resetRecord = rows[0];

    const [users] = await db.execute(
        `SELECT id FROM users WHERE id = ? LIMIT 1`,
        [resetRecord.user_id]
    );

    if (users.length === 0) {
        throw new Error("User not found");
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        await connection.execute(
            `UPDATE users SET password_hash = ? WHERE id = ?`,
            [passwordHash, resetRecord.user_id]
        );

        await connection.execute(
            `UPDATE password_reset_tokens SET used_at = NOW() WHERE id = ?`,
            [resetRecord.id]
        );

        // Revoke active refresh tokens so existing sessions must re-authenticate
        await connection.execute(
            `DELETE FROM refresh_tokens WHERE user_id = ?`,
            [resetRecord.user_id]
        );

        await connection.commit();
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    registerUser,
    loginUser,
    refreshUserToken,
    logoutUser,
    requestPasswordReset,
    resetUserPassword
};