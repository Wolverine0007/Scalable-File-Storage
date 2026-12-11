import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import Login from './pages/Login';
import Register from './pages/Register';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import Dashboard from './pages/Dashboard';
import { authApi } from './api/auth.api';

// ProtectedRoute checks if the user is logged in
function ProtectedRoute({ children }: { children: React.ReactNode }) {
    return authApi.isAuthenticated() ? (
        <>{children}</>
    ) : (
        <Navigate to="/login" replace />
    );
}

export default function App() {
    return (
        <Router>
            <Routes>
                {/* Public Authentication routes */}
                <Route path="/login" element={<Login />} />
                <Route path="/register" element={<Register />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/reset-password" element={<ResetPassword />} />

                {/* Protected Dashboard routes */}
                <Route
                    path="/"
                    element={
                        <ProtectedRoute>
                            <Dashboard />
                        </ProtectedRoute>
                    }
                />

                {/* Redirect any other path to Dashboard */}
                <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
        </Router>
    );
}
