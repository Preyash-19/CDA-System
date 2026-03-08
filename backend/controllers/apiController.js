const db = require('../models/db');
const serialReader = require('../serialReader');
const bcrypt = require('bcrypt');
const { generateToken } = require('../middleware/auth');

exports.login = async (req, res) => {
    const { username, password } = req.body;
    try {
        const result = await db.query("SELECT * FROM users WHERE username = $1", [username]);
        if (result.rows.length > 0) {
            const user = result.rows[0];
            const match = await bcrypt.compare(password, user.password_hash);
            if (match) {
                const sessionUser = { id: user.id, username: user.username, role: user.role };
                const token = generateToken(sessionUser);
                return res.json({ success: true, token, user: sessionUser });
            }
        }
        return res.status(401).json({ success: false, message: 'Invalid username or password.' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.signup = async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password || password.length < 6) {
        return res.status(400).json({ success: false, message: 'Invalid input. Password must be at least 6 characters.' });
    }

    try {
        // Check uniqueness
        const dupMatch = await db.query("SELECT id FROM users WHERE username = $1", [username]);
        if (dupMatch.rows.length > 0) {
            return res.status(409).json({ success: false, message: 'Username already exists.' });
        }

        // Hash & Insert
        const hash = await bcrypt.hash(password, 10);
        await db.query(`INSERT INTO users (username, password_hash, role) VALUES ($1, $2, 'Operator')`, [username, hash]);
        res.json({ success: true, message: 'Account created successfully.' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getChannels = async (req, res) => {
    try {
        const result = await db.query("SELECT * FROM channels ORDER BY id ASC");
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

// Phase 6 Default Ranges
const SENSOR_DEFAULTS = {
    'Temperature': { unit: '°C', min: 0, max: 100 },
    'Humidity': { unit: '%', min: 0, max: 100 },
    'Pressure': { unit: 'kPa', min: 90, max: 110 },
    'Voltage': { unit: 'V', min: 0, max: 24 },
    'Current': { unit: 'A', min: 0, max: 10 },
    'Flow': { unit: 'L/min', min: 0, max: 50 },
    'Level': { unit: '%', min: 0, max: 100 },
    'Speed': { unit: 'RPM', min: 0, max: 3000 },
    'Custom': { unit: '', min: 0, max: 100 }
};

exports.createChannel = async (req, res) => {
    const { channel_id_prefix, sensor_type, enabled, com_port, baud_rate } = req.body;
    try {
        const prefix = channel_id_prefix || 'CHXX';

        // Phase 8: If channel prefix exists, update and load it instead of blocking
        const searchRes = await db.query("SELECT * FROM channels WHERE channel_name LIKE $1", [`${prefix} %`]);
        if (searchRes.rows.length > 0) {
            const existingChannel = searchRes.rows[0];

            // Update port and baud if provided, and ensure enabled
            await db.query(
                "UPDATE channels SET enabled = true, com_port = $1, baud_rate = $2 WHERE id = $3",
                [com_port || existingChannel.com_port, baud_rate || existingChannel.baud_rate, existingChannel.id]
            );

            await serialReader.loadChannels();

            if (serialReader.io) {
                serialReader.io.emit('terminal_data', `Channel ${prefix} updated/added`);
            }

            const updatedRes = await db.query("SELECT * FROM channels WHERE id = $1", [existingChannel.id]);
            return res.json({ success: true, loaded: true, channel: updatedRes.rows[0] });
        }

        const channel_name = `${prefix} ${sensor_type}`;

        // Auto-assign default ranges based on Phase 6 specifications
        const defaults = SENSOR_DEFAULTS[sensor_type] || SENSOR_DEFAULTS['Custom'];
        const unit = defaults.unit;
        const min_range = defaults.min;
        const max_range = defaults.max;

        const insertQuery = `
            INSERT INTO channels (channel_name, sensor_type, unit, min_range, max_range, enabled, com_port, baud_rate) 
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *
        `;
        const result = await db.query(insertQuery, [channel_name, sensor_type, unit, min_range, max_range, enabled, com_port, baud_rate]);

        // notify serial reader
        await serialReader.loadChannels();

        // Phase 7: Add terminal push explicitly from the backend so it's consistent.
        if (serialReader.io) {
            serialReader.io.emit('terminal_data', `Channel ${prefix} added`);
        }

        res.json({ success: true, loaded: false, channel: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.createSensor = async (req, res) => {
    const { channel_id_prefix, sensor_type, com_port, baud_rate } = req.body;
    try {
        const prefix = channel_id_prefix || 'CHXX';
        const channel_name = `${prefix} ${sensor_type}`;

        // Check for duplicates: COM Port + Channel Name
        const dupCheck = await db.query(
            "SELECT * FROM channels WHERE com_port = $1 AND channel_name = $2",
            [com_port, channel_name]
        );

        if (dupCheck.rows.length > 0) {
            return res.status(409).json({ success: false, message: 'Sensor already exists.' });
        }

        const defaults = SENSOR_DEFAULTS[sensor_type] || SENSOR_DEFAULTS['Custom'];
        const unit = defaults.unit;
        const min_range = defaults.min;
        const max_range = defaults.max;

        const insertQuery = `
            INSERT INTO channels (channel_name, sensor_type, unit, min_range, max_range, enabled, com_port, baud_rate) 
            VALUES ($1, $2, $3, $4, $5, false, $6, $7) RETURNING *
        `;
        const result = await db.query(insertQuery, [channel_name, sensor_type, unit, min_range, max_range, com_port, baud_rate]);

        if (serialReader.io) {
            const timestamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
            serialReader.io.emit('terminal_data', `[${timestamp}] Sensor ${prefix} ${sensor_type} added on ${com_port}`);
        }

        res.json({ success: true, sensor: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.toggleChannel = async (req, res) => {
    const { id } = req.params;
    if (isNaN(parseInt(id))) return res.status(400).json({ success: false, message: 'Invalid channel ID.' });
    const { enabled } = req.body;
    try {
        await db.query("UPDATE channels SET enabled = $1 WHERE id = $2", [enabled, id]);
        // Notify serial reader to reload active channels
        await serialReader.loadChannels();
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

exports.updateChannel = async (req, res) => {
    const { id } = req.params;
    if (isNaN(parseInt(id))) return res.status(400).json({ success: false, message: 'Invalid channel ID.' });
    const { channel_name, sensor_type, unit, min_range, max_range, com_port, baud_rate } = req.body;
    try {
        await db.query(
            "UPDATE channels SET channel_name = $1, sensor_type = $2, unit = $3, min_range = $4, max_range = $5, com_port = $6, baud_rate = $7 WHERE id = $8",
            [channel_name, sensor_type, unit, min_range, max_range, com_port, baud_rate, id]
        );
        await serialReader.loadChannels();
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

exports.getHistory = async (req, res) => {
    const { channel_id, start_time, end_time, page = 1, limit = 100 } = req.query;
    let query = `
    SELECT sd.*, c.channel_name, c.unit 
    FROM sensor_data sd 
    JOIN channels c ON sd.channel_id = c.id 
    WHERE 1=1
  `;
    const params = [];
    let paramIndex = 1;

    if (channel_id) {
        query += ` AND sd.channel_id = $${paramIndex++}`;
        params.push(channel_id);
    }
    if (start_time) {
        query += ` AND sd.timestamp >= $${paramIndex++}`;
        params.push(start_time);
    }
    if (end_time) {
        query += ` AND sd.timestamp <= $${paramIndex++}`;
        params.push(end_time);
    }

    const offset = (page - 1) * limit;
    query += ` ORDER BY sd.timestamp DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
    params.push(limit, offset);

    try {
        const result = await db.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

exports.getAlerts = async (req, res) => {
    const { limit = 100 } = req.query;
    let query = `
    SELECT a.*, c.channel_name, c.unit 
    FROM alerts a 
    JOIN channels c ON a.channel_id = c.id 
    ORDER BY a.timestamp DESC LIMIT $1
    `;
    try {
        const result = await db.query(query, [limit]);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

exports.exportData = async (req, res) => {
    const { channel_id, start_time, end_time, format } = req.query;

    let query = `
    SELECT sd.timestamp, c.channel_name, sd.value, c.unit 
    FROM sensor_data sd 
    JOIN channels c ON sd.channel_id = c.id 
    WHERE 1=1
    `;
    const params = [];
    let paramIndex = 1;

    if (channel_id) {
        const ids = channel_id.split(',').map(id => parseInt(id, 10));
        query += ` AND sd.channel_id = ANY($${paramIndex++}::int[])`;
        params.push(ids);
    }
    if (start_time) {
        query += ` AND sd.timestamp >= $${paramIndex++}`;
        params.push(start_time);
    }
    if (end_time) {
        query += ` AND sd.timestamp <= $${paramIndex++}`;
        params.push(end_time);
    }

    query += ` ORDER BY sd.timestamp ASC LIMIT 50000`;

    try {
        const result = await db.query(query, params);
        const data = result.rows;

        if (format === 'csv') {
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', 'attachment; filename="export.csv"');
            let csv = 'Timestamp,Channel Name,Value,Unit\n';
            data.forEach(row => {
                csv += `${new Date(row.timestamp).toISOString()},"${row.channel_name}",${row.value},"${row.unit}"\n`;
            });
            return res.send(csv);
        } else {
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Content-Disposition', 'attachment; filename="export.json"');
            return res.json(data);
        }
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

exports.connectDevice = async (req, res) => {
    const { com_port } = req.params;
    if (!com_port) return res.status(400).json({ success: false, message: 'Invalid COM port.' });
    const { baud_rate, mode } = req.body;
    const result = await serialReader.connectDevice(com_port, baud_rate, mode || 'serial');
    res.json(result);
};

exports.disconnectDevice = async (req, res) => {
    const { com_port } = req.params;
    if (!com_port) return res.status(400).json({ success: false, message: 'Invalid COM port.' });
    const result = await serialReader.disconnectDevice(com_port);
    res.json(result);
};

// Start/Stop logically map to devices now rather than individual channels
exports.startDevice = async (req, res) => {
    const { com_port } = req.params;
    if (!com_port) return res.status(400).json({ success: false, message: 'Invalid COM port.' });
    const result = await serialReader.startDevice(com_port);
    res.json(result);
};

exports.stopDevice = async (req, res) => {
    const { com_port } = req.params;
    if (!com_port) return res.status(400).json({ success: false, message: 'Invalid COM port.' });
    const result = await serialReader.stopDevice(com_port);
    res.json(result);
};

// Deprecated global state, keeping purely for the connection mode
exports.getSystemState = (req, res) => {
    res.json({ state: 'MULTI-CHANNEL', mode: serialReader.mode });
};

exports.upsertAndConnectDevice = async (req, res) => {
    // Actually deprecated based on new architecture where Devices and Channels are distinct.
    // Kept merely returning 400 to force frontend to use correct sequence if migrating linearly.
    res.status(400).json({ error: "Deprecated. Use /api/devices/:com_port/connect." });
};

// --- Phase 13: User Management API ---
exports.getUsers = async (req, res) => {
    try {
        const result = await db.query("SELECT id, username, role, created_at FROM users ORDER BY id ASC");
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
};

exports.createUser = async (req, res) => {
    const { username, password, role } = req.body;
    try {
        const hash = await bcrypt.hash(password, 10);
        const result = await db.query(
            "INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id, username, role, created_at",
            [username, hash, role]
        );
        res.json({ success: true, user: result.rows[0] });
    } catch (err) {
        if (err.code === '23505') { // Unique violation
            res.status(400).json({ success: false, message: 'Username already exists' });
        } else {
            res.status(500).json({ success: false, message: err.message });
        }
    }
};

exports.deleteUser = async (req, res) => {
    const { id } = req.params;
    try {
        // Prevent deleting the very first admin to avoid lockout
        if (parseInt(id) === 1) {
            return res.status(403).json({ success: false, message: 'Cannot delete primary admin account' });
        }
        await db.query("DELETE FROM users WHERE id = $1", [id]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
