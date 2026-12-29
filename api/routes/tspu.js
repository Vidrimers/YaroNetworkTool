/**
 * TSPU Diagnostics API Route
 * POST /api/tspu/check — диагностика блокировок ТСПУ
 */

import express from 'express';
import { fullCheck } from '../utils/tspu-checker.js';

const router = express.Router();

const DEFAULT_IP = process.env.SERVER_IP || '89.124.70.156';

/**
 * POST /api/tspu/check
 * Body: { ip?: string }
 * Returns: полная диагностика сервера
 */
router.post('/check', async (req, res, next) => {
  try {
    const ip = req.body?.ip || DEFAULT_IP;

    // Валидация IP
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid IP address format',
      });
    }

    const result = await fullCheck(ip);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/tspu/report — приём отчёта диагностики с роутера (из РФ-сети)
 * Body: полный JSON отчёта + поле router_ts
 */
router.post('/report', async (req, res, next) => {
  try {
    const report = req.body;
    if (!report || typeof report !== 'object') {
      return res.status(400).json({ success: false, error: 'Empty report' });
    }

    const fs = await import('fs');
    const REPORT_FILE = process.env.TSPU_REPORT_FILE || '/home/xray-vpn/tspu-last-report.json';
    const enriched = {
      ...report,
      received_at: new Date().toISOString(),
    };
    fs.writeFileSync(REPORT_FILE, JSON.stringify(enriched, null, 2));

    res.json({ success: true, saved_at: enriched.received_at });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/tspu/last-report — последний отчёт роутера (для бота)
 */
router.get('/last-report', async (req, res, next) => {
  try {
    const fs = await import('fs');
    const REPORT_FILE = process.env.TSPU_REPORT_FILE || '/home/xray-vpn/tspu-last-report.json';

    if (!fs.existsSync(REPORT_FILE)) {
      return res.json({ success: false, error: 'no_report', message: 'Отчёт ещё не поступал' });
    }

    const report = JSON.parse(fs.readFileSync(REPORT_FILE, 'utf8'));
    res.json({ success: true, report });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/tspu/check
 * Query: ?ip=...
 * То же самое, но через GET для удобства
 */
router.get('/check', async (req, res, next) => {
  try {
    const ip = req.query.ip || DEFAULT_IP;

    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid IP address format',
      });
    }

    const result = await fullCheck(ip);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
