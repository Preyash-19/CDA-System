const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-daq-key-2026';

function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    // Format: Bearer <token>
    let token = authHeader && authHeader.split(' ')[1];

    // Fallback for window.open() downloads
    if (!token && req.query.token) {
        token = req.query.token;
    }

    if (!token) return res.status(401).json({ success: false, message: 'Access Denied: No token provided.' });

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.status(403).json({ success: false, message: 'Invalid or expired session.' });
        req.user = user;
        next();
    });
}

function generateToken(user) {
    return jwt.sign(user, JWT_SECRET, { expiresIn: '24h' });
}

module.exports = { authenticateToken, generateToken, JWT_SECRET };
