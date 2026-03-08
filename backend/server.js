const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const db = require('./models/db');
const serialReader = require('./serialReader');
const apiRoutes = require('./routes/api');

require('dotenv').config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*' }
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

// Inject io into request to use in controllers if needed
app.use((req, res, next) => {
    req.io = io;
    next();
});

// API Routes
app.use('/api', apiRoutes);

// Socket.io connection
io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);

    socket.on('disconnect', () => {
        console.log('Client disconnected:', socket.id);
    });
});

// Pass io to serialReader so it can broadcast data
serialReader.init(io);

// Load existing channels on startup
serialReader.loadChannels().then(() => {
    console.log('Initial channels loaded');
}).catch(err => {
    console.error('Failed to load initial channels:', err);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
