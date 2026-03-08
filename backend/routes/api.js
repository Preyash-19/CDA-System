const express = require('express');
const router = express.Router();
const apiController = require('../controllers/apiController');
const { authenticateToken } = require('../middleware/auth');

// Auth routes (unprotected)
router.post('/login', apiController.login);
router.post('/signup', apiController.signup);

// Channels
router.get('/channels', authenticateToken, apiController.getChannels);
router.post('/channels/new', authenticateToken, apiController.createChannel);
router.post('/sensors/new', authenticateToken, apiController.createSensor);
router.post('/channels/:id/toggle', authenticateToken, apiController.toggleChannel);
router.post('/channels/:id', authenticateToken, apiController.updateChannel);

// Data History & Alerts
router.get('/history', authenticateToken, apiController.getHistory);
router.get('/alerts', authenticateToken, apiController.getAlerts);
router.get('/export', authenticateToken, apiController.exportData);

// Serial Controls (Per Device now)
router.post('/devices/:com_port/connect', authenticateToken, apiController.connectDevice);
router.post('/devices/:com_port/disconnect', authenticateToken, apiController.disconnectDevice);
router.post('/devices/:com_port/start', authenticateToken, apiController.startDevice);
router.post('/devices/:com_port/stop', authenticateToken, apiController.stopDevice);

// System State
router.get('/system-state', authenticateToken, apiController.getSystemState);

// User Management (Phase 13)
router.get('/users', authenticateToken, apiController.getUsers);
router.post('/users', authenticateToken, apiController.createUser);
router.delete('/users/:id', authenticateToken, apiController.deleteUser);

module.exports = router;
