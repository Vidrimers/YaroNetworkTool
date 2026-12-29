/**
 * API Routes для статистики и трафика
 */

import express from 'express';
import ClientModel from '../../database/models/client.js';
import TrafficLogModel from '../../database/models/traffic-log.js';

const router = express.Router();
const DB_PATH = process.env.DB_PATH || './database/vpn.db';
const clientModel = new ClientModel(DB_PATH);
const trafficLogModel = new TrafficLogModel(DB_PATH);

/**
 * GET /clients/:uuid/traffic - Получить статистику трафика клиента
 */
router.get('/clients/:uuid/traffic', async (req, res, next) => {
  try {
    const { uuid } = req.params;
    const { startDate, endDate } = req.query;

    const client = await clientModel.getByUuid(uuid);
    if (!client) {
      return res.status(404).json({
        success: false,
        error: 'Client not found'
      });
    }

    const stats = await trafficLogModel.getClientStats(uuid, { startDate, endDate });
    const dailyLogs = await trafficLogModel.getByClient(uuid, { startDate, endDate, limit: 30 });

    res.json({
      success: true,
      traffic: {
        uuid: client.uuid,
        traffic_limit_gb: client.traffic_limit_gb,
        traffic_used_gb: parseFloat(client.traffic_used_gb.toFixed(2)),
        traffic_remaining_gb: parseFloat((client.traffic_limit_gb - client.traffic_used_gb).toFixed(2)),
        reset_date: client.traffic_reset_date,
        stats,
        daily_usage: dailyLogs.map(log => ({
          date: log.date,
          gb: (log.bytes_total / (1024 ** 3)).toFixed(2),
          connections: log.connections_count
        }))
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /clients/:uuid/status - Получить статус клиента
 */
router.get('/clients/:uuid/status', async (req, res, next) => {
  try {
    const { uuid } = req.params;
    const client = await clientModel.getByUuid(uuid);

    if (!client) {
      return res.status(404).json({
        success: false,
        error: 'Client not found'
      });
    }

    const now = new Date();
    const endDate = new Date(client.subscription_end);
    const isExpired = endDate < now;
    const isOverLimit = client.traffic_used_gb >= client.traffic_limit_gb;

    res.json({
      success: true,
      status: {
        uuid: client.uuid,
        status: client.status,
        is_active: client.status === 'active' && !isExpired && !isOverLimit,
        is_expired: isExpired,
        is_over_limit: isOverLimit,
        blocked_reason: client.blocked_reason,
        last_connection: client.last_connection
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /clients/:uuid/reset - Сбросить месячный счетчик трафика
 */
router.post('/clients/:uuid/reset', async (req, res, next) => {
  try {
    const { uuid } = req.params;
    const client = await clientModel.resetTraffic(uuid);

    res.json({
      success: true,
      message: 'Traffic counter reset successfully',
      client
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /stats/active - Получить активные подключения
 */
router.get('/active', async (req, res, next) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const dailyStats = await trafficLogModel.getDailyStats(today);

    res.json({
      success: true,
      active_connections: {
        date: today,
        active_clients: dailyStats?.active_clients || 0,
        total_connections: dailyStats?.total_connections || 0,
        total_gb: dailyStats?.total_gb || '0.00'
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /stats/top - Получить топ клиентов по трафику
 */
router.get('/top', async (req, res, next) => {
  try {
    const { startDate, endDate, limit = 10 } = req.query;
    
    const topClients = await trafficLogModel.getTopClients({
      startDate,
      endDate,
      limit: parseInt(limit)
    });

    // Добавляем информацию о клиентах
    const enrichedClients = await Promise.all(
      topClients.map(async (item) => {
        const client = await clientModel.getByUuid(item.client_uuid);
        return {
          ...item,
          name: client?.name || 'Unknown',
          email: client?.email
        };
      })
    );

    res.json({
      success: true,
      top_clients: enrichedClients
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /stats/connections - Текущие соединения по протоколам (снимок) + живой трафик xray по клиентам
 * Данные берутся из ss (established) и StatsService xray (с последнего рестарта xray)
 */
router.get('/connections', async (req, res, next) => {
  try {
    const { exec } = await import('child_process');
    const { promisify } = await import('util');
    const execAsync = promisify(exec);

    // VPN-порты сервера: порт -> название протокола
    const VPN_PORTS = {
      8443: 'Reality XHTTP',
      8445: 'Reality XHTTP 2',
      8446: 'Reality Vision',
      443: 'HTTPS (nginx → Vision/Sites)',
      2053: 'VLESS WS TLS (nginx)',
      8448: 'SS2022',
      8449: 'VLESS WS (localhost/nginx)',
    };

    // --- 1. Соединения по портам (ss) ---
    const ports = {};
    const clients = {}; // ip -> { count, ports: Set }
    let total = 0;

    try {
      const { stdout } = await execAsync('ss -Htn state established', { timeout: 8000 });
      for (const line of stdout.split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 4) continue;
        const local = parts[3] || '';
        const peer = parts[4] || '';

        const localPort = parseInt((local.match(/:(\d+)$/) || [])[1], 10);
        const peerPort = parseInt((peer.match(/:(\d+)$/) || [])[1], 10);

        // Серверный сокет: локальный порт из списка VPN
        if (!VPN_PORTS[localPort]) continue;
        ports[localPort] = (ports[localPort] || 0) + 1;
        total++;

        // IP клиента (peer), исключаем loopback (это nginx/localhost-прокси)
        const peerIp = (peer.match(/^([\d.]+|\[[^\]]+\]):/) || [])[1] || '';
        const cleanIp = peerIp.replace(/^\[|\]$/g, '');
        if (cleanIp && cleanIp !== '127.0.0.1' && cleanIp !== '::1') {
          if (!clients[cleanIp]) clients[cleanIp] = { count: 0, ports: new Set() };
          clients[cleanIp].count++;
          clients[cleanIp].ports.add(localPort);
        }
      }
    } catch (e) {
      console.error('[STATS] ss error:', e.message);
    }

    // --- 2. Hysteria2 (UDP: ss не показывает сессии QUIC, считаем по логу) ---
    const hysteria = { listening: false, connects_30m: 0, clients: [] };
    try {
      const { stdout: ul } = await execAsync('ss -ulnp', { timeout: 5000 });
      hysteria.listening = ul.includes(':8447');
    } catch (e) {
      console.error('[STATS] ss udp error:', e.message);
    }
    try {
      const { stdout: jl } = await execAsync(
        'journalctl -u hysteria-server --since "30 min ago" --no-pager 2>/dev/null',
        { timeout: 8000 }
      );
      hysteria.connects_30m = (jl.match(/client connected/g) || []).length;
      const addrs = jl.match(/"addr":\s*"([^"]+)"/g) || [];
      hysteria.clients = [...new Set(addrs.map((s) => s.replace(/.*"addr":\s*"/, '').replace(/:.*/, '')))];
    } catch (e) {
      console.error('[STATS] hysteria log error:', e.message);
    }

    // --- 3. Живой трафик по клиентам (xray StatsService) ---
    const users = {};
    try {
      const { stdout } = await execAsync(
        '/usr/local/bin/xray api statsquery --server=127.0.0.1:10085 -pattern user',
        { timeout: 8000 }
      );
      const parsed = JSON.parse(stdout);
      for (const s of parsed.stat || []) {
        // name: user>>>NAME>>>traffic>>>uplink|downlink
        const m = s.name.match(/^user>>>(.*?)>>>traffic>>>(uplink|downlink)$/);
        if (!m) continue;
        const [, name, dir] = m;
        if (!users[name]) users[name] = { uplink: 0, downlink: 0 };
        users[name][dir] = s.value || 0;
      }
    } catch (e) {
      console.error('[STATS] xray stats error:', e.message);
    }

    // --- 4. Трафик по протоколам (xray StatsService, с последнего рестарта xray) ---
    const inboundTraffic = {}; // in-8443 -> { uplink, downlink }
    try {
      const { stdout } = await execAsync(
        '/usr/local/bin/xray api statsquery --server=127.0.0.1:10085 -pattern inbound',
        { timeout: 8000 }
      );
      const parsed = JSON.parse(stdout);
      for (const s of parsed.stat || []) {
        // name: inbound>>>in-8443>>>traffic>>>uplink|downlink
        const m = s.name.match(/^inbound>>>(in-\d+)>>>(uplink|downlink|traffic>>>(uplink|downlink))$/);
        if (!m) continue;
        const tag = m[1];
        const dir = m[2].includes('>>>') ? m[3] : m[2];
        if (!inboundTraffic[tag]) inboundTraffic[tag] = { uplink: 0, downlink: 0 };
        inboundTraffic[tag][dir] = s.value || 0;
      }
    } catch (e) {
      console.error('[STATS] xray inbound stats error:', e.message);
    }

    // --- 5. Время старта xray (за какой период накоплен трафик) ---
    let xrayStarted = null;
    try {
      const { stdout } = await execAsync(
        "pgrep -f 'xray run' | head -1 | xargs -r ps -o lstart= -p",
        { timeout: 5000 }
      );
      xrayStarted = stdout.trim() || null;
    } catch (e) {
      console.error('[STATS] xray start time error:', e.message);
    }

    // Формируем ответ
    const topClients = Object.entries(clients)
      .map(([ip, v]) => ({ ip, connections: v.count, ports: Array.from(v.ports) }))
      .sort((a, b) => b.connections - a.connections)
      .slice(0, 10);

    const usersList = Object.entries(users)
      .map(([name, v]) => ({ name, uplink: v.uplink, downlink: v.downlink }))
      .filter((u) => u.uplink > 0 || u.downlink > 0)
      .sort((a, b) => (b.uplink + b.downlink) - (a.uplink + a.downlink));

    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      xray_started: xrayStarted,
      total_connections: total,
      ports: Object.entries(VPN_PORTS).map(([port, name]) => ({
        port: parseInt(port, 10),
        name,
        connections: ports[port] || 0,
        traffic: inboundTraffic[`in-${port}`] || null, // null = нет счётчика (nginx-порты)
      })),
      hysteria2: {
        port: 8447,
        protocol: 'UDP',
        listening: hysteria.listening,
        connects_30m: hysteria.connects_30m,
        clients: hysteria.clients,
      },
      top_clients: topClients,
      users_traffic: usersList,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /stats/devices - Получить количество активных устройств для каждого клиента
 */
router.get('/devices', async (req, res, next) => {
  try {
    const XRAY_LOG_PATH = process.env.XRAY_LOG_PATH || '/var/log/xray/access.log';
    const ACTIVE_WINDOW_MINUTES = 5;
    
    // Получаем всех клиентов
    const clients = await clientModel.getAll();
    const nameToUuid = new Map();
    clients.forEach(c => nameToUuid.set(c.name, c.uuid));
    
    // Читаем логи X-Ray
    const { exec } = await import('child_process');
    const { promisify } = await import('util');
    const execAsync = promisify(exec);
    
    let stdout = '';
    try {
      const result = await execAsync(`tail -n 1000 ${XRAY_LOG_PATH}`);
      stdout = result.stdout;
    } catch (err) {
      return res.json({ success: true, devices: {} });
    }
    
    const now = Date.now();
    const activeWindowMs = ACTIVE_WINDOW_MINUTES * 60 * 1000;
    const devicesByClient = new Map();
    
    // Парсим логи
    const lines = stdout.split('\n');
    for (const line of lines) {
      if (!line.includes('accepted')) continue;
      
      const nameMatch = line.match(/email:\s*(.+?)$/);
      if (!nameMatch) continue;
      
      const clientName = nameMatch[1].trim();
      const uuid = nameToUuid.get(clientName);
      if (!uuid) continue;
      
      const ipMatch = line.match(/from\s+(\d+\.\d+\.\d+\.\d+)/);
      if (!ipMatch) continue;
      
      const timeMatch = line.match(/^(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})/);
      if (!timeMatch) continue;
      
      const timestamp = new Date(timeMatch[1].replace(/\//g, '-')).getTime();
      if (now - timestamp > activeWindowMs) continue;
      
      if (!devicesByClient.has(uuid)) {
        devicesByClient.set(uuid, new Set());
      }
      devicesByClient.get(uuid).add(ipMatch[1]);
    }
    
    // Формируем ответ
    const devices = {};
    for (const [uuid, ips] of devicesByClient) {
      devices[uuid] = { count: ips.size, ips: Array.from(ips) };
    }
    
    res.json({ success: true, devices });
  } catch (error) {
    next(error);
  }
});

export default router;
