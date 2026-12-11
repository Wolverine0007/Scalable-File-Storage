const {
    registerUser,
    loginUser,
    refreshUserToken,
    logoutUser,
    requestPasswordReset,
    resetUserPassword
} = require("../services/auth.service");

async function register(req, res) {
    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({
                success: false,
                message: "Name, email and password are required"
            });
        }

        if (password.length < 6) {
            return res.status(400).json({
                success: false,
                message: "Password must contain at least 6 characters"
            });
        }

        const user = await registerUser(
            name,
            email,
            password
        );

        res.status(201).json({
            success: true,
            message: "User registered successfully",
            user
        });

    } catch (error) {
        console.error("Registration error:", error);

        if (error.message === "Email already registered") {
            return res.status(409).json({
                success: false,
                message: error.message
            });
        }

        res.status(500).json({
            success: false,
            message: "Registration failed"
        });
    }
}

async function login(req, res) {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required"
            });
        }

        const result = await loginUser(
            email,
            password
        );

        res.json({
            success: true,
            message: "Login successful",
            ...result
        });

    } catch (error) {
        console.error("Login error:", error);

        if (error.message === "Invalid email or password") {
            return res.status(401).json({
                success: false,
                message: error.message
            });
        }

        res.status(500).json({
            success: false,
            message: "Login failed"
        });
    }
}

async function refresh(req, res) {
    try {
        const { refreshToken } = req.body;

        if (!refreshToken) {
            return res.status(400).json({
                success: false,
                message: "Refresh token is required"
            });
        }

        const result = await refreshUserToken(refreshToken);

        res.json({
            success: true,
            message: "Token refreshed successfully",
            ...result
        });

    } catch (error) {
        console.error("Refresh error:", error);

        if (error.message === "Invalid or expired refresh token" || error.message === "User not found") {
            return res.status(401).json({
                success: false,
                message: error.message
            });
        }

        res.status(500).json({
            success: false,
            message: "Token refresh failed"
        });
    }
}

async function logout(req, res) {
    try {
        const { refreshToken } = req.body;

        if (!refreshToken) {
            return res.status(400).json({
                success: false,
                message: "Refresh token is required"
            });
        }

        await logoutUser(refreshToken);

        res.json({
            success: true,
            message: "Logout successful"
        });

    } catch (error) {
        console.error("Logout error:", error);
        res.status(500).json({
            success: false,
            message: "Logout failed"
        });
    }
}

async function forgotPassword(req, res) {
    try {
        const { email } = req.body;

        if (!email || typeof email !== "string" || !email.trim()) {
            return res.status(400).json({
                success: false,
                message: "Email is required"
            });
        }

        const frontendOrigin = process.env.FRONTEND_URL || req.headers.origin;
        const result = await requestPasswordReset(email, frontendOrigin);

        const responseBody = {
            success: true,
            message: "If an account with that email exists, a password reset link has been generated."
        };

        // In non-production environments without an email provider, expose the reset link for local testing
        if (process.env.NODE_ENV !== "production" && result.sent && result.resetUrl) {
            responseBody.devResetUrl = result.resetUrl;
        }

        res.json(responseBody);

    } catch (error) {
        console.error("Forgot password error:", error);
        res.status(500).json({
            success: false,
            message: "Failed to process password reset request"
        });
    }
}

async function resetPassword(req, res) {
    try {
        const { token, newPassword } = req.body;

        if (!token || typeof token !== "string" || !newPassword || typeof newPassword !== "string") {
            return res.status(400).json({
                success: false,
                message: "Reset token and new password are required"
            });
        }

        if (newPassword.length < 6) {
            return res.status(400).json({
                success: false,
                message: "Password must contain at least 6 characters"
            });
        }

        await resetUserPassword(token, newPassword);

        res.json({
            success: true,
            message: "Password reset successful. Please sign in with your new password."
        });

    } catch (error) {
        console.error("Reset password error:", error);

        if (error.message === "Invalid or expired password reset token" || error.message === "User not found") {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        res.status(500).json({
            success: false,
            message: "Failed to reset password"
        });
    }
}

module.exports = {
    register,
    login,
    refresh,
    logout,
    forgotPassword,
    resetPassword
};