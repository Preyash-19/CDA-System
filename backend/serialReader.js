const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');
const db = require('./models/db');

class SerialReader {
    constructor() {
        this.io = null;

        // mode is global for how new channels act
        this.mode = 'simulator'; // 'serial' or 'simulator'

        // Connections mapping: comPort -> { port, parser, simInterval, sysState }
        this.connections = new Map();

        // Active channels cache: { channel_name: { id, min_range, max_range, com_port, baud_rate ... } } 
        this.activeChannels = new Map();
    }

    init(io) {
        this.io = io;
    }

    async loadChannels() {
        try {
            const res = await db.query("SELECT * FROM channels WHERE enabled = true");
            this.activeChannels.clear();
            for (let ch of res.rows) {
                const prefixMatch = ch.channel_name.match(/^(CH\d+)/);
                const prefix = prefixMatch ? prefixMatch[1] : ch.channel_name;
                this.activeChannels.set(prefix, ch);

                // If the device is already connected/running, update this specific channel state
                const conn = this.connections.get(ch.com_port);
                if (conn && conn.sysState && conn.sysState !== ch.status) {
                    await db.query("UPDATE channels SET status = $1 WHERE id = $2", [conn.sysState, ch.id]);
                    ch.status = conn.sysState;
                    if (this.io) {
                        this.io.emit('channel_state_update', { channel_id: ch.id, state: conn.sysState });
                    }
                }
            }
        } catch (err) {
            console.error('Error loading channels:', err);
        }
    }

    async setDeviceState(comPort, newState) {
        if (!this.connections.has(comPort)) {
            this.connections.set(comPort, { sysState: 'IDLE' });
        }

        const conn = this.connections.get(comPort);
        conn.sysState = newState;

        // Update all channels under this port
        for (let [prefix, ch] of this.activeChannels) {
            if (ch.com_port === comPort) {
                ch.status = newState;
                if (this.io) {
                    this.io.emit('channel_state_update', { channel_id: ch.id, state: newState });
                }
            }
        }

        try {
            await db.query("UPDATE channels SET status = $1 WHERE com_port = $2", [newState, comPort]);
        } catch (err) {
            console.error('Error logging state:', err);
        }
    }

    getChannelDataById(id) {
        for (let [prefix, ch] of this.activeChannels) {
            if (ch.id === parseInt(id)) return { prefix, ...ch };
        }
        return null;
    }

    // DEVICE CONNECTION
    async connectDevice(comPort, baudRate, mode = 'serial') {
        this.mode = mode; // Apply last selected mode

        if (this.mode === 'serial') {
            try {
                const port = new SerialPort({
                    path: comPort,
                    baudRate: parseInt(baudRate) || 9600
                });
                const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

                const connState = this.connections.get(comPort) || {};
                connState.port = port;
                connState.parser = parser;
                this.connections.set(comPort, connState);

                port.on('open', () => {
                    const msg = `[${comPort}] Serial port OPENED at ${baudRate} baud`;
                    console.log(msg);
                    if (this.io) this.io.emit('terminal_data', msg);
                    this.setDeviceState(comPort, 'CONNECTED');
                });

                port.on('error', (err) => {
                    const errMsg = `[${comPort}] Serial Error: ${err.message}`;
                    console.error(errMsg);
                    if (this.io) this.io.emit('terminal_data', errMsg);
                    this.setDeviceState(comPort, 'IDLE');
                });

                port.on('close', () => {
                    const msg = `[${comPort}] Serial port CLOSED`;
                    console.log(msg);
                    if (this.io) this.io.emit('terminal_data', msg);
                    this.setDeviceState(comPort, 'IDLE');
                });

                parser.on('data', (data) => this.handleIncomingData(data, comPort));
            } catch (err) {
                const errMsg = `[${comPort}] Failed to open port: ${err.message}`;
                console.error(errMsg);
                return { success: false, error: err.message };
            }
        } else {
            const msg = `Device connected on ${comPort}. (Simulator Mode)`;
            console.log(msg);
            if (this.io) this.io.emit('terminal_data', `${comPort} connected`);
            this.connections.set(comPort, { sysState: 'CONNECTED' });
            this.setDeviceState(comPort, 'CONNECTED');
        }

        return { success: true };
    }

    async disconnectDevice(comPort) {
        const conn = this.connections.get(comPort);
        if (conn && conn.sysState === 'RUNNING') {
            await this.stopDevice(comPort);
        }

        // Directly set device to IDLE
        await this.setDeviceState(comPort, 'IDLE');
        if (conn && conn.port && conn.port.isOpen) {
            conn.port.close();
        }
        if (conn) {
            conn.port = null;
            conn.parser = null;
        }
        const msg = `Device disconnected on ${comPort}`;
        console.log(msg);
        if (this.io) this.io.emit('terminal_data', `${comPort} disconnected`);
        return { success: true };
    }

    // START / STOP DEVICE
    async startDevice(comPort) {
        const conn = this.connections.get(comPort);
        if (!conn || conn.sysState === 'IDLE') return { success: false, error: 'Not connected' };

        await this.setDeviceState(comPort, 'RUNNING');

        const msg = `Acquisition started on ${comPort}`;
        console.log(msg);
        if (this.io) this.io.emit('terminal_data', `Acquisition started`);

        if (this.mode === 'simulator') {
            if (this.simGlobalInterval) clearInterval(this.simGlobalInterval);
            this.simGlobalInterval = setInterval(() => this.generateGlobalSimulatorData(), 1000);
        }
        return { success: true };
    }

    async stopDevice(comPort) {
        const conn = this.connections.get(comPort);
        if (!conn || conn.sysState !== 'RUNNING') return { success: false, error: 'Not running' };

        if (this.mode === 'simulator') {
            let anyRunning = Array.from(this.connections.values()).some(c => c.sysState === 'RUNNING');
            if (!anyRunning && this.simGlobalInterval) {
                clearInterval(this.simGlobalInterval);
                this.simGlobalInterval = null;
            }
        }

        const msg = `Acquisition stopped on ${comPort}`;
        console.log(msg);
        if (this.io) this.io.emit('terminal_data', `Acquisition stopped`);

        await this.setDeviceState(comPort, 'STOPPED');
        return { success: true };
    }

    // DATA HANDLING
    async handleIncomingData(line, sourceComPort = null) {
        const text = line.trim();
        if (!text) return;

        // Group outputs per port to match requirement: [TIME] COM3 CH01:25.4°C CH02:60.2%
        let terminalOutputParts = [];

        const parts = text.split(',');
        for (let part of parts) {
            const [key, valStr] = part.split(':');
            if (key && valStr) {
                const prefix = key.trim();
                const value = parseFloat(valStr);

                if (isNaN(value)) {
                    console.warn(`[${sourceComPort || 'INTERNAL'}] Received non-numeric value for ${prefix}: ${valStr}`);
                    continue;
                }

                // Look up channel configuration
                const ch = this.activeChannels.get(prefix);
                if (ch) {
                    // Check if this incoming line matches the connected device port
                    if (sourceComPort && ch.com_port !== sourceComPort) continue;

                    // Push formatted output snippet for terminal: e.g. "CH01:25.6°C"
                    terminalOutputParts.push(`${prefix}:${value.toFixed(1)}${ch.unit || ''}`);

                    // Only process database updates if the device is actually RUNNING
                    const conn = this.connections.get(ch.com_port);
                    if (conn && conn.sysState === 'RUNNING') {
                        await this.processChannelValue(prefix, value);
                    }
                }
            }
        }

        // Broadcast single formatted string to terminal including timestamp and COM port
        if (terminalOutputParts.length > 0 && this.io) {
            const timestamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
            const portInfo = sourceComPort ? `${sourceComPort} ` : '';
            this.io.emit('terminal_data', `[${timestamp}] ${portInfo}${terminalOutputParts.join(' ')}`);
        }
    }

    async processChannelValue(prefix, value) {
        const channel = this.activeChannels.get(prefix);
        if (!channel) return;

        let status = 'Normal';

        // Phase 6: Only Normal and Warning states. Warning is within 10% or exceeding bounds.
        // The user said "Warning should trigger if the value is within 10% of the min or max limits."
        // We will also just cap "exceeding" logic into Warning now since Alarm is gone.
        const range = channel.max_range - channel.min_range;
        if (channel.min_range !== null && value <= channel.min_range + 0.1 * range) status = 'Warning';
        if (channel.max_range !== null && value >= channel.max_range - 0.1 * range) status = 'Warning';

        const payload = {
            channel_id: channel.id,
            channel_name: channel.channel_name,
            value: value,
            unit: channel.unit,
            status: status,
            com_port: channel.com_port,
            timestamp: new Date()
        };

        if (this.io) {
            this.io.emit('channel_data', payload);
        }

        try {
            await db.query("INSERT INTO sensor_data (channel_id, value) VALUES ($1, $2)", [channel.id, value]);

            if (status !== 'Normal') {
                await db.query(
                    "INSERT INTO alerts (channel_id, value, alert_type) VALUES ($1, $2, $3)",
                    [channel.id, value, status]
                );
            }
        } catch (err) {
            console.error('Error inserting sensor data or alerts:', err);
        }
    }

    generateGlobalSimulatorData() {
        // Group simulated lines by port
        let simulatedLinesByPort = new Map();

        for (let [prefix, ch] of this.activeChannels) {
            const conn = this.connections.get(ch.com_port);
            if (conn && conn.sysState === 'RUNNING') {
                const min = ch.min_range !== null ? ch.min_range : 0;
                const max = ch.max_range !== null ? ch.max_range : 100;
                const range = max - min;

                let val = min + (Math.random() * range);
                if (Math.random() > 0.95) val = min - (range * 0.2);
                if (Math.random() > 0.95) val = max + (range * 0.2);

                if (!simulatedLinesByPort.has(ch.com_port)) {
                    simulatedLinesByPort.set(ch.com_port, []);
                }
                simulatedLinesByPort.get(ch.com_port).push(`${prefix}:${val.toFixed(1)}`);
            }
        }

        for (let [port, parts] of simulatedLinesByPort) {
            if (parts.length > 0) {
                const mockText = parts.join(',');
                this.handleIncomingData(mockText, port);
            }
        }
    }
}

module.exports = new SerialReader();
