/**
 * API Routes для подписки
 */

import express from 'express';
import ClientModel from '../../database/models/client.js';
import { generateSubscription, generateXrayConfig, subscriptionToBase64 } from '../utils/subscription-generator.js';

const router = express.Router();
const DB_PATH = process.env.DB_PATH || './database/vpn.db';
const clientModel = new ClientModel(DB_PATH);

// Клиенты которые поддерживают Xray JSON с балансировщиком
const XRAY_CLIENTS = /xray|v2ray|clash|hiddify|throne|nekobox|streisand|fool|shadowrocket|stash|sing-box/i;

/**
 * GET /subscription/:uuid - Получить подписку клиента
 * Авто-определение формата по User-Agent:
 * - sing-box/Hiddify/Throne/Clash → JSON с группой "Авто"
 * - Остальные → plain text (base64)
 */
router.get('/:uuid', async (req, res, next) => {
  try {
    const { uuid } = req.params;
    const { format } = req.query;
    const userAgent = req.get('User-Agent') || '';
    
    // Читаем переменные окружения внутри обработчика
    const SERVER_IP = process.env.SERVER_IP;
    const XRAY_PUBLIC_KEY = process.env.XRAY_PUBLIC_KEY;
    const XRAY_SHORT_ID = process.env.XRAY_SHORT_ID;
    const XRAY_SNI = process.env.XRAY_SNI || 'www.microsoft.com';
    const SS2022_PASSWORD = process.env.SS2022_PASSWORD;
    
    const client = await clientModel.getByUuid(uuid);
    
    if (!client) {
      return res.status(404).json({
        success: false,
        error: 'Client not found'
      });
    }
    
    if (client.status !== 'active') {
      return res.status(403).json({
        success: false,
        error: 'Client is not active'
      });
    }

    const subscriptionParams = {
      uuid: client.uuid,
      serverIp: SERVER_IP,
      publicKey: XRAY_PUBLIC_KEY,
      shortId: XRAY_SHORT_ID,
      sni: XRAY_SNI,
      ss2022Password: SS2022_PASSWORD,
      clientName: client.name
    };

    // Данные для заголовка subscription-userinfo: клиенты (Happ, INCY, v2rayNG)
    // показывают «Трафик: X / Y ГБ» и «Действует до» из этих значений.
    // download/total — в байтах, expire — unix-time окончания подписки.
    const GB = 1024 ** 3;
    const usedBytes = Math.max(0, Math.round((client.traffic_used_gb || 0) * GB));
    const totalBytes = Math.max(0, Math.round((client.traffic_limit_gb || 0) * GB));
    const expireTs = client.subscription_end
      ? Math.floor(new Date(client.subscription_end).getTime() / 1000)
      : 0;
    const userinfo = `upload=0; download=${usedBytes}; total=${totalBytes}; expire=${expireTs}`;

    // Определяем формат: явный параметр > User-Agent > plain text
    const wantsXray = format === 'xray' || (!format && XRAY_CLIENTS.test(userAgent));

    if (wantsXray) {
      // Профиль роутинга: ?profile=full | ru-direct | ru-split (по умолчанию ru-direct)
      const profile = ['full', 'ru-direct', 'ru-split'].includes(req.query.profile)
        ? req.query.profile
        : 'ru-direct';

      // Xray JSON с балансировщиком "Авто" (leastLoad)
      const xrayConfig = generateXrayConfig({ ...subscriptionParams, profile });
      res.set('Content-Type', 'application/json');
      res.set('Profile-Update-Interval', '6');
      res.set('Subscription-Userinfo', userinfo);
      return res.json(xrayConfig);
    }

    if (format === 'json') {
      const subscription = generateSubscription(subscriptionParams);
      return res.json({
        success: true,
        subscription: subscription
      });
    }

    // По умолчанию — Base64 plain text
    const subscription = generateSubscription(subscriptionParams);
    const base64 = subscriptionToBase64(subscription);
    res.set('Content-Type', 'text/plain');
    res.set('Profile-Update-Interval', '6');
    res.set('Subscription-Userinfo', userinfo);
    res.send(base64);
    
  } catch (error) {
    next(error);
  }
});

export default router;
