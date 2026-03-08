require('dotenv').config();
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');

async function init() {
    const defaultCredentials = {
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
        host: process.env.DB_HOST || 'localhost',
        port: process.env.DB_PORT || 5432
    };

    const client1 = new Client(defaultCredentials);
    try {
        await client1.connect();
        await client1.query(`CREATE DATABASE ${process.env.DB_NAME || 'daq_system'}`);
        console.log('Database created successfully.');
    } catch (e) {
        console.log('Database may already exist:', e.message);
    } finally {
        await client1.end();
    }

    const client2 = new Client({ ...defaultCredentials, database: process.env.DB_NAME || 'daq_system' });
    try {
        await client2.connect();
        const sqlPath = path.join(__dirname, 'database', 'schema.sql');
        const sql = fs.readFileSync(sqlPath, 'utf8');
        await client2.query(sql);
        console.log('Schema loaded successfully.');

        // Seed default admin with bcrypt
        const adminExt = await client2.query("SELECT * FROM users WHERE username = 'admin'");
        if (adminExt.rows.length === 0) {
            const hash = await bcrypt.hash('admin123', 10);
            await client2.query(
                "INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3)",
                ['admin', hash, 'admin']
            );
            console.log('Default admin seeded with bcrypt hash.');
        }

    } catch (e) {
        console.error('Schema insertion error:', e.message);
    } finally {
        await client2.end();
    }
}

init();
