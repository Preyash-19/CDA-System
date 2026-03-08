require('dotenv').config();
const { Client } = require('pg');

async function dropUsers() {
    const client = new Client({
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
        host: process.env.DB_HOST || 'localhost',
        port: process.env.DB_PORT || 5432,
        database: process.env.DB_NAME || 'daq_system'
    });

    await client.connect();
    await client.query('DROP TABLE IF EXISTS users CASCADE');
    console.log('users table dropped');
    await client.end();
}

dropUsers().catch(console.error);
