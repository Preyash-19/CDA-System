// Check auth
const token = localStorage.getItem('daq_token');
const user = JSON.parse(localStorage.getItem('daq_user'));

if (!token && window.location.pathname.endsWith('dashboard.html')) {
    window.location.href = '/index.html';
}

// Phase 14: Global Fetch Interceptor for JWT tokens
const originalFetch = window.fetch;
window.fetch = async function () {
    let [resource, config] = arguments;
    if (!config) config = {};
    if (!config.headers) config.headers = {};

    // Attach token if exists
    if (token && resource.startsWith('/api') && resource !== '/api/login' && resource !== '/api/signup') {
        config.headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await originalFetch(resource, config);

    // Global session auto-logout on unauthorized
    if (response.status === 401 || response.status === 403) {
        localStorage.removeItem('daq_token');
        localStorage.removeItem('daq_user');
        window.location.href = '/index.html';
        return Promise.reject('Unauthorized session');
    }

    return response;
};

if (user) {
    const userDisplay = document.getElementById('userNameDisplay');
    if (userDisplay) userDisplay.textContent = user.username.toUpperCase() + ` (${user.role})`;
}

// Global UI State
let activeView = 'dashboard';
let selectedChannelId = null;
let selectedChannelName = null;
let autoScrollEnabled = true;

// RBAC Enforcement flag
const IS_VIEWER = user && user.role.toLowerCase() === 'viewer';
const IS_ADMIN = user && user.role.toLowerCase() === 'admin';

// System Data
let channelsInfo = {}; // id -> channel
let channelValues = {}; // id -> latest value & status
let terminalLines = [];

// Chart Instance
let liveChart = null;

// DOM Elements
const views = document.querySelectorAll('.content-view');
const navLinks = document.querySelectorAll('.nav-links li');
const channelsGrid = document.getElementById('channelsGrid');
const terminalWindow = document.getElementById('terminalWindow');
const chartCtx = document.getElementById('liveChart');

// Hardware Controls
const sysStateText = document.getElementById('sysStateText');

// Init
async function init() {
    enforceRBAC();
    setupNav();
    await fetchChannels();
    setupSocket();
    setupControls();
    setupLogout();
    initChart();
    setupTerminalResizer();
    setupTopbarDeviceActions();
    if (activeView === 'settings') renderSettings();
}

function setupTopbarDeviceActions() {
    const actions = ['connect', 'disconnect', 'start', 'stop'];
    actions.forEach(action => {
        const btnId = `btnTop${action.charAt(0).toUpperCase() + action.slice(1)}`;
        const btn = document.getElementById(btnId);
        if (btn) {
            btn.addEventListener('click', () => {
                if (!selectedChannelId) return alert('Please select a channel first.');
                deviceAction(selectedChannelId, action);
            });
        }
    });
}

// Phase 13: RBAC Enforcements
function enforceRBAC() {
    // Hide Admin-only tabs
    if (IS_ADMIN) {
        const navUsers = document.getElementById('nav-users');
        if (navUsers) navUsers.style.display = 'block';
    }

    // Completely lock out controls for Viewers
    if (IS_VIEWER) {
        const btnAdd = document.getElementById('btnAddSensor');
        if (btnAdd) btnAdd.disabled = true;

        const btnClear = document.getElementById('btnClearTerminal');
        if (btnClear) btnClear.disabled = true;

        // Card level controls are disabled by IS_VIEWER check in updateBtnStates
    }
}

// Navigation
function setupNav() {
    navLinks.forEach(link => {
        link.addEventListener('click', () => {
            navLinks.forEach(l => l.classList.remove('active'));
            link.classList.add('active');
            activeView = link.dataset.view;

            views.forEach(v => v.classList.remove('active'));
            const targetView = document.getElementById('view-' + activeView);
            if (targetView) targetView.classList.add('active');

            if (activeView === 'settings') {
                renderSettings();
            } else if (activeView === 'history') {
                populateHistoryFilters();
                fetchHistory();
            } else if (activeView === 'alerts') {
                fetchAlerts();
            } else if (activeView === 'export') {
                populateExportChannels();
            } else if (activeView === 'users' && IS_ADMIN) {
                fetchUsers();
            }
        });
    });
}

function setupLogout() {
    const btn = document.getElementById('logoutBtn');
    if (btn) {
        btn.addEventListener('click', () => {
            localStorage.removeItem('daq_token');
            localStorage.removeItem('daq_user');
            window.location.href = '/index.html';
        });
    }
}

// API Calls
async function fetchChannels() {
    try {
        const res = await fetch('/api/channels');
        const data = await res.json();
        channelsInfo = {};
        data.forEach(ch => {
            channelsInfo[ch.id] = ch;
        });
        renderChannelCards();
        // Phase 8: Ensure stats update natively upon load so Active Counters show existing channels immediately
        updateStats();

        // Auto-select the first channel if none selected
        if (!selectedChannelId && Object.keys(channelsInfo).length > 0) {
            const firstChannelId = Object.keys(channelsInfo)[0];
            selectedChannelId = firstChannelId;
            updateTopbarBtnStates();
            // Also select the card visually
            const card = document.getElementById(`card-${firstChannelId}`);
            if (card) {
                card.classList.add('selected');
            }
        }
    } catch (err) {
        console.error('Error fetching channels:', err);
    }
}

// REST Hardware Controls (Global removed in Phase 4)
function setupControls() {
    // We only keep the system state polling to see the "GLOBAL STATE: MULTI-CHANNEL" label
    fetch('/api/system-state').then(r => r.json()).then(data => {
        updateSystemStateUI(data.state);
    });
}

// Socket.io
function setupSocket() {
    const socket = io();

    socket.on('system_state', (data) => {
        updateSystemStateUI(data.state);
    });

    socket.on('terminal_data', (text) => {
        appendTerminal(text);
    });

    socket.on('channel_state_update', (data) => {
        updateBtnStates(data.channel_id, data.state);
    });

    socket.on('channel_data', (data) => {
        updateChannelData(data);
    });

    const btnClearTerminal = document.getElementById('btnClearTerminal');
    if (btnClearTerminal) {
        btnClearTerminal.addEventListener('click', () => {
            terminalLines = [];
            if (terminalWindow) terminalWindow.innerHTML = '';
        });
    }
}

function updateSystemStateUI(state) {
    if (!sysStateText) return;
    sysStateText.textContent = state;
    sysStateText.className = 'status-value';
    if (state === 'MULTI-CHANNEL') {
        sysStateText.classList.add('badge-running');
    }
}

function updateBtnStates(chId, state) {
    // Update the status text in the channelsInfo cache
    if (channelsInfo[chId]) {
        channelsInfo[chId].status = state;
    }

    const statusLbl = document.getElementById(`status-lbl-${chId}`);
    if (statusLbl) statusLbl.textContent = state;

    const card = document.getElementById(`card-${chId}`);
    if (card) {
        card.dataset.acq = state;
        // Sync CSS classes for indicators
        card.classList.remove('status-IDLE', 'status-CONNECTED', 'status-RUNNING', 'status-STOPPED', 'status-Normal', 'status-Warning', 'status-Alarm');
        card.classList.add(`status-${state}`);
    }

    // If this channel is the selected one, sync the topbar buttons
    if (parseInt(chId) === selectedChannelId) {
        updateTopbarBtnStates();
    }
}

function updateTopbarBtnStates() {
    const btnC = document.getElementById(`btnTopConnect`);
    const btnD = document.getElementById(`btnTopDisconnect`);
    const btnS = document.getElementById(`btnTopStart`);
    const btnT = document.getElementById(`btnTopStop`);

    if (!btnC) return;

    if (!selectedChannelId) {
        btnC.disabled = false; // Connect enabled even without selection
        btnD.disabled = true; btnS.disabled = true; btnT.disabled = true;
        return;
    }

    // Viewer lock
    if (IS_VIEWER) {
        btnC.disabled = true; btnD.disabled = true; btnS.disabled = true; btnT.disabled = true;
        return;
    }

    const ch = channelsInfo[selectedChannelId];
    if (!ch) return;

    const state = ch.status || 'IDLE';

    if (state === 'IDLE') {
        btnC.disabled = false; btnD.disabled = true; btnS.disabled = true; btnT.disabled = true;
    } else if (state === 'CONNECTED') {
        btnC.disabled = true; btnD.disabled = false; btnS.disabled = false; btnT.disabled = true;
    } else if (state === 'RUNNING') {
        btnC.disabled = true; btnD.disabled = true; btnS.disabled = true; btnT.disabled = false;
    } else if (state === 'STOPPED') {
        btnC.disabled = true; btnD.disabled = false; btnS.disabled = false; btnT.disabled = true;
    }
}

function appendTerminal(text) {
    if (!terminalWindow) return;

    // Add timestamp prefix explicitly if not present
    let finalMsg = text;
    if (!text.startsWith('[')) {
        const time = new Date().toLocaleTimeString('en-GB'); // 24hr format HH:MM:SS
        finalMsg = `[${time}] ${text}`;
    }

    terminalLines.push(finalMsg);
    if (terminalLines.length > 500) terminalLines.shift(); // Keep last 500

    const div = document.createElement('div');
    div.className = 'terminal-line';
    div.textContent = finalMsg;
    terminalWindow.appendChild(div);

    // Phase 13 Smart Auto-scroll
    if (autoScrollEnabled) {
        terminalWindow.scrollTop = terminalWindow.scrollHeight;
    }
}

// Smart manual scrolling check
if (terminalWindow) {
    terminalWindow.addEventListener('scroll', () => {
        const isAtBottom = terminalWindow.scrollHeight - terminalWindow.scrollTop <= terminalWindow.clientHeight + 10;
        autoScrollEnabled = isAtBottom;
    });
}

function renderChannelCards() {
    if (!channelsGrid) return;
    channelsGrid.innerHTML = '';

    Object.values(channelsInfo).forEach(ch => {
        if (!ch.enabled) return;

        const card = document.createElement('div');
        const status = ch.status || 'IDLE';
        card.className = `channel-card status-${status}`;
        card.dataset.acq = status;
        card.dataset.val = 'Normal';
        card.id = `card-${ch.id}`;
        card.dataset.id = ch.id;

        const prefixMatch = ch.channel_name.match(/^(CH\d+)/);
        const prefix = prefixMatch ? prefixMatch[1] : `CH${ch.id.toString().padStart(2, '0')}`;
        const namePart = ch.channel_name.substring(ch.channel_name.indexOf(' ') + 1);

        card.innerHTML = `
            <div class="channel-status-indicator"></div>
            <div class="ch-meta" style="font-weight: 600; font-size: 11px; color: var(--text-secondary);">
                ${ch.com_port}
            </div>
            <div class="ch-info" style="font-size: 12px; margin: 2px 0;">
                <span style="color: var(--text-secondary)">Channel:</span>
                <span style="font-weight: 700; color: var(--text-primary)">${prefix}</span>
            </div>
            <div class="ch-info" style="font-size: 12px; margin: 2px 0;">
                <span style="color: var(--text-secondary)">Sensor:</span>
                <span style="font-weight: 600; color: var(--text-primary)">${namePart}</span>
            </div>
            <div class="ch-val-wrap" style="margin: 4px 0;">
                <span style="color: var(--text-secondary); font-size: 12px;">Value:</span>
                <span class="ch-val" id="val-${ch.id}" style="font-size: 20px; font-weight: 800; color: var(--primary);">--</span>
                <span class="ch-unit" style="font-size: 12px; color: var(--text-secondary); margin-left: 2px;">${ch.unit || ''}</span>
            </div>
            <div class="ch-meta" style="font-size: 11px; border-top: 1px solid rgba(255,255,255,0.05); padding-top: 4px; margin-top: auto;">
                <span style="color: var(--text-secondary)">State:</span>
                <span id="status-lbl-${ch.id}" style="font-weight: 700; color: var(--text-primary); text-transform: uppercase;">${ch.status || 'IDLE'}</span>
            </div>
        `;

        card.addEventListener('click', () => {
            document.querySelectorAll('.channel-card').forEach(c => c.classList.remove('selected'));
            card.classList.add('selected');
            selectedChannelId = ch.id;
            selectedChannelName = ch.channel_name;

            // Phase 7: Explicitly format Live Graph - CHXX Type without duplicating
            let titleStr = ch.channel_name;
            if (titleStr.startsWith('Live Graph - ')) {
                // Should not happen, but just in case
                titleStr = titleStr.replace('Live Graph - ', '');
            }
            document.getElementById('graphChannelName').textContent = ch.channel_name;
            updateChartConfig(ch.channel_name);

            if (chPrefixSelect && prefixMatch) {
                chPrefixSelect.value = prefixMatch[1];
            }

            // Sync topbar buttons when selecting a card
            updateTopbarBtnStates();
        });

        channelsGrid.appendChild(card);
    });

    // Restore selection highlight and sync if already selected
    if (selectedChannelId) {
        const selCard = document.getElementById(`card-${selectedChannelId}`);
        if (selCard) {
            selCard.classList.add('selected');
            updateTopbarBtnStates();
        }
    }
}

window.chAction = async function (id, action) {
    // Deprecated per-channel logic, mapping this for safety but users now connect at device level
    console.warn('Deprecated channel level action called. Use device buttons.');
};

function updateChannelData(data) {
    // Only update data if the channel is in RUNNING state
    if (!channelsInfo[data.channel_id] || channelsInfo[data.channel_id].status !== 'RUNNING') {
        return;
    }

    channelValues[data.channel_id] = data;

    // Update Card
    const valEl = document.getElementById(`val-${data.channel_id}`);
    const cardEl = document.getElementById(`card-${data.channel_id}`);

    if (valEl) {
        valEl.textContent = parseFloat(data.value).toFixed(1);
    }
    if (cardEl) {
        cardEl.dataset.val = data.status;
        if (selectedChannelId === data.channel_id) {
            cardEl.classList.add('selected');
        }
    }

    updateStats();

    if (selectedChannelId === data.channel_id) {
        // Double check chart is visualizing correct channel length
        addDataToChart(data.value, new Date(data.timestamp));
    }
}

function updateStats() {
    let active = Object.values(channelsInfo).filter(c => c.enabled).length;
    let normal = 0, warning = 0;

    Object.keys(channelsInfo).forEach(id => {
        if (!channelsInfo[id].enabled) return;
        const state = channelValues[id] ? channelValues[id].status : 'Normal';
        if (state === 'Normal') normal++;
        if (state === 'Warning') warning++;
    });

    document.getElementById('statActive').textContent = active;
    document.getElementById('statNormal').textContent = normal;
    document.getElementById('statWarning').textContent = warning;
}

// Chart.js Setup
function initChart() {
    if (!chartCtx) return;

    Chart.defaults.color = '#8b949e';
    Chart.defaults.font.family = 'Inter';

    liveChart = new Chart(chartCtx, {
        type: 'line',
        data: {
            labels: [],
            datasets: [{
                label: 'Sensor Value',
                data: [],
                borderColor: '#58a6ff',
                backgroundColor: 'rgba(88, 166, 255, 0.1)',
                borderWidth: 2,
                pointRadius: 0,
                fill: true,
                tension: 0.3
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            scales: {
                x: {
                    grid: { color: 'rgba(48, 54, 61, 0.5)' },
                    ticks: { maxTicksLimit: 10 }
                },
                y: {
                    grid: { color: 'rgba(48, 54, 61, 0.5)' }
                }
            },
            plugins: {
                legend: { display: false }
            }
        }
    });
}

function updateChartConfig(name) {
    if (!liveChart) return;
    // Clear old data when switching channels
    liveChart.data.labels = [];
    liveChart.data.datasets[0].data = [];
    liveChart.data.datasets[0].label = name;
    liveChart.update();
}

function addDataToChart(val, timeObj) {
    if (!liveChart) return;

    const timeStr = timeObj.toLocaleTimeString('en-US', { hour12: false });
    liveChart.data.labels.push(timeStr);
    liveChart.data.datasets[0].data.push(val);

    // Keep last 100 points
    if (liveChart.data.labels.length > 100) {
        liveChart.data.labels.shift();
        liveChart.data.datasets[0].data.shift();
    }

    liveChart.update();
}

// Settings View (Basic Implementation)
function renderSettings() {
    const tbody = document.querySelector('#settingsTable tbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    Object.values(channelsInfo).forEach(ch => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${ch.id}</td>
            <td><input type="text" class="input-sm" id="s-name-${ch.id}" value="${ch.channel_name}"></td>
            <td>${ch.sensor_type || ''}</td>
            <td><input type="text" class="input-sm" id="s-unit-${ch.id}" value="${ch.unit || ''}" style="width:60px"></td>
            <td><input type="number" class="input-sm" id="s-min-${ch.id}" value="${ch.min_range || 0}" style="width:80px"></td>
            <td><input type="number" class="input-sm" id="s-max-${ch.id}" value="${ch.max_range || 100}" style="width:80px"></td>
            <td><input type="text" class="input-sm" id="s-port-${ch.id}" value="${ch.com_port || ''}" style="width:80px"></td>
            <td><input type="number" class="input-sm" id="s-baud-${ch.id}" value="${ch.baud_rate || 9600}" style="width:80px"></td>
            <td>
                <input type="checkbox" id="s-en-${ch.id}" ${ch.enabled ? 'checked' : ''}>
            </td>
            <td>
                <button class="btn btn-primary btn-sm" onclick="saveChannel(${ch.id})">Save</button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

window.saveChannel = async function (id) {
    const data = {
        channel_name: document.getElementById(`s-name-${id}`).value,
        unit: document.getElementById(`s-unit-${id}`).value,
        min_range: parseFloat(document.getElementById(`s-min-${id}`).value),
        max_range: parseFloat(document.getElementById(`s-max-${id}`).value),
        com_port: document.getElementById(`s-port-${id}`).value,
        baud_rate: parseInt(document.getElementById(`s-baud-${id}`).value),
        enabled: document.getElementById(`s-en-${id}`).checked
    };

    // 1. Toggle Endpoint
    await fetch(`/api/channels/${id}/toggle`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: data.enabled })
    });

    // 2. Update Details endpoint
    await fetch(`/api/channels/${id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    });

    // Refresh
    await fetchChannels();
};

// --- Phase 2: History ---
function populateHistoryFilters() {
    const select = document.getElementById('histChannelFilter');
    if (!select) return;
    select.innerHTML = '<option value="">All Channels</option>';
    Object.values(channelsInfo).forEach(ch => {
        select.innerHTML += `<option value="${ch.id}">${ch.channel_name}</option>`;
    });
}

document.getElementById('btnFetchHistory')?.addEventListener('click', fetchHistory);

async function fetchHistory() {
    const tbody = document.querySelector('#historyTable tbody');
    const loading = document.getElementById('histLoading');
    if (!tbody) return;

    tbody.innerHTML = '';
    if (loading) loading.style.display = 'block';

    const chId = document.getElementById('histChannelFilter')?.value || '';
    const st = document.getElementById('histStartFilter')?.value || '';
    const et = document.getElementById('histEndFilter')?.value || '';

    let url = `/api/history?limit=100`;
    if (chId) url += `&channel_id=${chId}`;
    if (st) url += `&start_time=${st}`;
    if (et) url += `&end_time=${et}`;

    try {
        const res = await fetch(url);
        const data = await res.json();
        if (loading) loading.style.display = 'none';

        data.forEach(row => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${new Date(row.timestamp).toLocaleString()}</td>
                <td>${row.channel_id}</td>
                <td>${row.channel_name}</td>
                <td>${row.value}</td>
                <td>${row.unit || ''}</td>
            `;
            tbody.appendChild(tr);
        });
    } catch (err) {
        if (loading) loading.style.display = 'none';
        console.error('History fetch error', err);
    }
}

// --- Phase 2: Alerts ---
document.getElementById('btnFetchAlerts')?.addEventListener('click', fetchAlerts);

async function fetchAlerts() {
    const tbody = document.querySelector('#alertsTable tbody');
    const loading = document.getElementById('alertsLoading');
    if (!tbody) return;

    tbody.innerHTML = '';
    if (loading) loading.style.display = 'block';

    try {
        const res = await fetch('/api/alerts?limit=100');
        const data = await res.json();
        if (loading) loading.style.display = 'none';

        data.forEach(row => {
            const tr = document.createElement('tr');
            const colorClass = row.alert_type === 'Alarm' ? 'text-danger' : 'text-warning';
            tr.innerHTML = `
                <td>${new Date(row.timestamp).toLocaleString()}</td>
                <td>${row.channel_name}</td>
                <td class="${colorClass} font-weight-bold">${row.alert_type.toUpperCase()}</td>
                <td>${row.value} ${row.unit || ''}</td>
            `;
            tbody.appendChild(tr);
        });
    } catch (err) {
        if (loading) loading.style.display = 'none';
        console.error('Alerts fetch error', err);
    }
}

// --- Phase 12: Export Redesign ---
function populateExportChannels() {
    const list = document.getElementById('exportChannelsList');
    if (!list) return;

    list.innerHTML = '';
    Object.values(channelsInfo).forEach(ch => {
        const prefixMatch = ch.channel_name.match(/^(CH\d+)/);
        const prefix = prefixMatch ? prefixMatch[1] : `CH${ch.id.toString().padStart(2, '0')}`;
        const namePart = ch.channel_name.substring(ch.channel_name.indexOf(' ') + 1);

        list.innerHTML += `
            <label class="checkbox-item">
                <input type="checkbox" value="${ch.id}" class="export-ch-cb">
                <span style="font-weight:600; width:45px; display:inline-block;">${prefix}</span> 
                <span style="opacity: 0.8">${namePart}</span>
            </label>
        `;
    });

    // Bind change events
    document.querySelectorAll('.export-ch-cb').forEach(cb => {
        cb.addEventListener('change', updateExportSummary);
    });

    // Initialize default state
    updateExportSummary();
}

// Format Cards Select
document.querySelectorAll('.format-card').forEach(card => {
    card.addEventListener('click', (e) => {
        document.querySelectorAll('.format-card').forEach(c => c.classList.remove('selected'));
        const current = e.currentTarget;
        current.classList.add('selected');
        document.getElementById('exportFormat').value = current.dataset.format;
        updateExportSummary();
    });
});

// Select All / Clear 
document.getElementById('btnSelectAll')?.addEventListener('click', () => {
    document.querySelectorAll('.export-ch-cb').forEach(cb => cb.checked = true);
    updateExportSummary();
});

document.getElementById('btnClearAll')?.addEventListener('click', () => {
    document.querySelectorAll('.export-ch-cb').forEach(cb => cb.checked = false);
    updateExportSummary();
});

// Time filter tracking
document.getElementById('exportStart')?.addEventListener('change', updateExportSummary);
document.getElementById('exportEnd')?.addEventListener('change', updateExportSummary);

function updateExportSummary() {
    const cbs = document.querySelectorAll('.export-ch-cb:checked');
    const selectedCount = cbs.length;

    const sumChannels = document.getElementById('sumChannels');
    const sumTime = document.getElementById('sumTime');
    const sumFormat = document.getElementById('sumFormat');
    const sumRecords = document.getElementById('sumRecords');
    const btnExport = document.getElementById('btnExport');
    const emptyState = document.getElementById('exportEmptyState');

    if (sumChannels) sumChannels.textContent = selectedCount;

    const st = document.getElementById('exportStart')?.value;
    const et = document.getElementById('exportEnd')?.value;

    if (sumTime) {
        if (!st && !et) sumTime.textContent = 'All Time';
        else if (st && !et) sumTime.textContent = 'From ' + new Date(st).toLocaleDateString();
        else if (!st && et) sumTime.textContent = 'Until ' + new Date(et).toLocaleDateString();
        else sumTime.textContent = new Date(st).toLocaleDateString() + ' - ' + new Date(et).toLocaleDateString();
    }

    const fmt = document.getElementById('exportFormat')?.value || 'csv';
    if (sumFormat) sumFormat.textContent = fmt.toUpperCase();

    // Artificial estimation logic for professional feel
    if (sumRecords) {
        if (selectedCount === 0) sumRecords.textContent = '--';
        else {
            let multiplier = (st || et) ? 421 : 1240;
            sumRecords.textContent = '~' + (selectedCount * multiplier).toLocaleString();
        }
    }

    // Toggle Button state
    if (btnExport && emptyState) {
        if (selectedCount === 0) {
            btnExport.disabled = true;
            emptyState.style.display = 'block';
        } else {
            btnExport.disabled = false;
            emptyState.style.display = 'none';
        }
    }
}

document.getElementById('btnExport')?.addEventListener('click', () => {
    const cbs = document.querySelectorAll('.export-ch-cb:checked');
    const selectedIds = Array.from(cbs).map(cb => cb.value).join(',');

    const st = document.getElementById('exportStart')?.value || '';
    const et = document.getElementById('exportEnd')?.value || '';
    const format = document.getElementById('exportFormat')?.value || 'csv';

    let url = `/api/export?format=${format}&token=${token}`; // Pass token in query for window.open
    if (selectedIds) url += `&channel_id=${selectedIds}`;
    if (st) url += `&start_time=${st}`;
    if (et) url += `&end_time=${et}`;

    const btn = document.getElementById('btnExport');
    const textEl = document.getElementById('btnExportText');
    if (!textEl) return;

    const oldText = textEl.innerText;

    // UX feedback
    btn.disabled = true;
    textEl.innerText = 'Preparing export file...';

    setTimeout(() => {
        window.open(url, '_blank');
        textEl.innerText = oldText;
        btn.disabled = false;
    }, 1500); // UI delay for polish
});


// --- Phase 6: Topbar Control Actions ---

// Professional Device Actions (mapped to card buttons)
window.deviceAction = async function (channelId, action) {
    const ch = channelsInfo[channelId];
    if (!ch) return;

    let body = { channel_id: channelId };
    if (action === 'connect') {
        const mode = document.getElementById('connMode')?.value || 'serial';
        const baud = document.getElementById('newChBaud')?.value || '9600';
        body.mode = mode;
        body.baud_rate = baud;
    }

    try {
        const res = await fetch(`/api/devices/${encodeURIComponent(ch.com_port)}/${action}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: Object.keys(body).length > 0 ? JSON.stringify(body) : null
        });
        const result = await res.json();

        if (result.success) {
            // Immediately update the local state
            if (action === 'connect') {
                channelsInfo[channelId].status = 'CONNECTED';
            } else if (action === 'start') {
                channelsInfo[channelId].status = 'RUNNING';
            } else if (action === 'stop') {
                channelsInfo[channelId].status = 'STOPPED';
            } else if (action === 'disconnect') {
                // Disconnect affects all channels on the same COM port
                Object.values(channelsInfo).forEach(ch => {
                    if (ch.com_port === channelsInfo[channelId].com_port) {
                        ch.status = 'IDLE';
                        updateBtnStates(ch.id, 'IDLE');
                    }
                });
            }
            updateBtnStates(channelId, channelsInfo[channelId].status);
            if (selectedChannelId === channelId) {
                updateTopbarBtnStates();
            }
        } else {
            alert(`Device action failed: ${result.error || result.message}`);
        }
    } catch (err) {
        console.error('Device action failed', err);
    }
};

function syncTopbarButtons() {
    // Topbar buttons removed/deprecated in professional layout
}

document.getElementById('btnTopConnect')?.addEventListener('click', () => {
    if (!selectedChannelId) return alert('Please select a channel first.');
    deviceAction(selectedChannelId, 'connect');
});

document.getElementById('btnTopDisconnect')?.addEventListener('click', () => {
    if (!selectedChannelId) return alert('Please select a channel first.');
    deviceAction(selectedChannelId, 'disconnect');
});

document.getElementById('btnTopStart')?.addEventListener('click', () => {
    if (!selectedChannelId) return alert('Please select a channel first.');
    deviceAction(selectedChannelId, 'start');
});

document.getElementById('btnTopStop')?.addEventListener('click', () => {
    if (!selectedChannelId) return alert('Please select a channel first.');
    deviceAction(selectedChannelId, 'stop');
});

document.getElementById('btnAddSensor')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnAddSensor');
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Adding...';

    const data = {
        channel_id_prefix: document.getElementById('newChPrefix').value,
        sensor_type: document.getElementById('newChType').value,
        com_port: document.getElementById('newChPort').value,
        baud_rate: parseInt(document.getElementById('newChBaud').value),
        enabled: true
    };

    try {
        const res = await fetch('/api/channels/new', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        const result = await res.json();

        if (result.success || result.loaded) {
            // Immediately add the new channel to channelsInfo and render the card
            channelsInfo[result.channel.id] = result.channel;
            renderChannelCards(); // Render immediately
            selectedChannelId = result.channel.id; // auto-select
            updateTopbarBtnStates();
            // Still fetch to ensure consistency, but in background
            fetchChannels();
        } else {
            alert('Failed to add sensor: ' + (result.error || result.message || 'Unknown server error'));
        }
    } catch (err) {
        console.error('Error adding sensor', err);
        alert('Action failed: Could not reach server.');
    } finally {
        btn.disabled = false;
        btn.textContent = oldText;
    }
});

document.getElementById('btnAddSensorOnly')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnAddSensorOnly');
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Adding...';

    const data = {
        channel_id_prefix: document.getElementById('newChPrefix').value,
        sensor_type: document.getElementById('newChType').value,
        com_port: document.getElementById('newChPort').value,
        baud_rate: parseInt(document.getElementById('newChBaud').value)
    };

    try {
        const res = await fetch('/api/sensors/new', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        const result = await res.json();

        if (result.success) {
            // No need to fetchChannels() as we don't want cards
            // The terminal message is handled by the backend via Socket.IO
        } else {
            alert(result.message || 'Failed to add sensor');
        }
    } catch (err) {
        console.error('Error adding sensor', err);
        alert('Action failed: Could not reach server.');
    } finally {
        btn.disabled = false;
        btn.textContent = oldText;
    }
});

// Deprecated card-level status update, now handled by the centralized version at line 229
// function updateBtnStates(channelId, status) { ... }


// --- Phase 13: Terminal Resizer ---
function setupTerminalResizer() {
    const resizer = document.getElementById('terminalResizer');
    const panel = document.getElementById('terminalPanel');
    if (!resizer || !panel) return;

    let isResizing = false;

    resizer.addEventListener('mousedown', (e) => {
        isResizing = true;
        resizer.classList.add('active');
        document.body.style.cursor = 'ns-resize';
        // Prevent generic text selection while dragging
        document.body.style.userSelect = 'none';
        e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
        if (!isResizing) return;

        // Calculate new height relative to the bottom of the window
        const newHeight = window.innerHeight - e.clientY - 20; // 20px bottom pad

        // Limits constraints (Phase 13 Req: 120px min, 40% max height)
        const maxHeight = window.innerHeight * 0.4;
        const minHeight = 120;

        if (newHeight >= minHeight && newHeight <= maxHeight) {
            panel.style.height = `${newHeight}px`;
        }
    });

    document.addEventListener('mouseup', () => {
        if (isResizing) {
            isResizing = false;
            resizer.classList.remove('active');
            document.body.style.cursor = 'default';
            document.body.style.userSelect = 'auto';
            // Snap the terminal back to bottom auto-scroll if it was expanded
            if (terminalWindow) terminalWindow.scrollTop = terminalWindow.scrollHeight;
        }
    });
}


// --- Phase 13: User Administration API Logic ---
async function fetchUsers() {
    const tbody = document.querySelector('#usersTable tbody');
    if (!tbody) return;

    try {
        const res = await fetch('/api/users');
        const data = await res.json();
        tbody.innerHTML = '';

        data.forEach(u => {
            const roleClass = u.role === 'admin' ? 'role-admin' : (u.role === 'operator' ? 'role-operator' : 'role-viewer');
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${u.id}</td>
                <td style="font-weight:600">${u.username}</td>
                <td><span class="role-badge ${roleClass}">${u.role}</span></td>
                <td>${new Date(u.created_at).toLocaleString()}</td>
                <td>
                    ${u.id === 1 ? '<span style="color:#8b949e;font-size:12px;">Primary Admin (Protected)</span>' : `<button class="btn btn-outline btn-sm text-danger" onclick="deleteUser(${u.id})">Delete</button>`}
                </td>
            `;
            tbody.appendChild(tr);
        });
    } catch (err) {
        console.error('Failed to fetch users', err);
    }
}

document.getElementById('btnShowAddUser')?.addEventListener('click', () => {
    document.getElementById('addUserForm').style.display = 'block';
});
document.getElementById('btnCancelUser')?.addEventListener('click', () => {
    document.getElementById('addUserForm').style.display = 'none';
});

document.getElementById('btnSaveUser')?.addEventListener('click', async () => {
    const username = document.getElementById('newUsername').value;
    const password = document.getElementById('newPassword').value;
    const role = document.getElementById('newUserRole').value.toLowerCase();

    if (!username || !password) return alert('Username and Password required.');

    try {
        const res = await fetch('/api/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, role })
        });
        const result = await res.json();
        if (result.success) {
            document.getElementById('newUsername').value = '';
            document.getElementById('newPassword').value = '';
            document.getElementById('addUserForm').style.display = 'none';
            fetchUsers();
        } else {
            alert(result.message || 'Error saving user');
        }
    } catch (err) {
        console.error(err);
        alert('Action Failed.');
    }
});

window.deleteUser = async function (id) {
    if (!confirm('Are you sure you want to completely delete this user?')) return;
    try {
        const res = await fetch(`/api/users/${id}`, { method: 'DELETE' });
        const result = await res.json();
        if (result.success) {
            fetchUsers();
        } else {
            alert(result.message || 'Deletion failed.');
        }
    } catch (err) {
        console.error(err);
    }
};

if (window.location.pathname.endsWith('dashboard.html')) {
    init();
}
