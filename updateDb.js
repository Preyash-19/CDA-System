require('dotenv').config();
const { Client } = require('pg');

async function update() {
    const client = new Client({
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD,
        host: process.env.DB_HOST || 'localhost',
        port: process.env.DB_PORT || 5432,
        database: process.env.DB_NAME || 'daq_system'
    });

    try {
        await client.connect();
        await client.query(`
      CREATE TABLE IF NOT EXISTS alerts (
          id SERIAL PRIMARY KEY,
          channel_id INTEGER REFERENCES channels(id) ON DELETE CASCADE,
          value FLOAT NOT NULL,
          alert_type VARCHAR(20) NOT NULL,
          timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
        console.log('Alerts table created successfully.');
    } catch (e) {
        console.error('Update schema error:', e.message);
    } finally {
        await client.end();
    }
}

update();
