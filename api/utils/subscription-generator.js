/**
 * Генератор подписки для мультипротокольного VPN
 */

/**
 * Генерирует подписку для клиента (plain text ссылки)
 */
export function generateSubscription({
  uuid,
  serverIp,
  publicKey,
  shortId,
  sni = 'www.microsoft.com',
  ss2022Password,
  clientName = 'MyVPN'
}) {
  const nodes = [];
  const realityServerIp = '1xbetlineboom.xyz';

  // 1-5: Reality прямые
  nodes.push(generateVlessLink({ name: `${clientName} - Reality XHTTP`, uuid, serverIp: realityServerIp, port: 8443, network: 'xhttp', security: 'reality', publicKey, shortId, sni, path: '/api/v1/documents' }));
  nodes.push(generateVlessLink({ name: `${clientName} - Reality XHTTP 2`, uuid, serverIp: realityServerIp, port: 8445, network: 'xhttp', security: 'reality', publicKey, shortId, sni, path: '/api/v1/documents' }));
  nodes.push(generateVlessLink({ name: `${clientName} - Reality Vision`, uuid, serverIp: realityServerIp, port: 8446, network: 'tcp', security: 'reality', publicKey, shortId, sni, flow: 'xtls-rprx-vision' }));
  nodes.push(generateVlessLink({ name: `${clientName} - Reality Vision 443`, uuid, serverIp: realityServerIp, port: 443, network: 'tcp', security: 'reality', publicKey, shortId, sni, flow: 'xtls-rprx-vision' }));

  // 6-7: VLESS WS TLS
  nodes.push(generateVlessLink({ name: `${clientName} - VLESS WS TLS 443`, uuid, serverIp, port: 443, network: 'ws', security: 'tls', sni: serverIp, path: '/vless-ws' }));
  nodes.push(generateVlessLink({ name: `${clientName} - VLESS WS TLS 2053`, uuid, serverIp, port: 2053, network: 'ws', security: 'tls', sni: serverIp, path: '/vless-ws' }));

  // 8: SS2022
  if (ss2022Password) {
    nodes.push(generateShadowsocksLink({ name: `${clientName} - SS2022`, password: ss2022Password, serverIp, port: 8448, method: '2022-blake3-aes-128-gcm' }));
  }

  // Прямой незашифрованный VLESS WS (порт 8449) убран: listen переведён на 127.0.0.1,
  // доступ только через nginx с TLS (ссылки "VLESS WS TLS 443/2053" выше)

  // 9: Hysteria2
  nodes.push(generateHysteria2Link({
    name: `${clientName} - Hysteria2`,
    password: process.env.HYSTERIA2_PASSWORD || 'admin_test_password_123',
    serverIp,
    port: process.env.HYSTERIA2_PORT || '123',
    obfs: { type: 'salamander', password: process.env.HYSTERIA2_OBFS_PASSWORD || 'cry_me_a_r1ver_2024' }
  }));

  return { version: 1, nodes };
}

/**
 * Генерирует Xray конфиг (простой формат — как у рабочих провайдеров)
 */
export function generateXrayConfig({
  uuid,
  serverIp,
  publicKey,
  shortId,
  sni = 'www.microsoft.com',
  ss2022Password,
  clientName = 'MyVPN',
  profile = 'ru-direct'
}) {
  const outbounds = [];
  const domain = '1xbetlineboom.xyz';

  function addReality({ tag, server, port, network, flow = '' }) {
    const streamSettings = {
      network,
      security: 'reality',
      realitySettings: { serverName: sni, fingerprint: 'firefox', publicKey, shortId }
    };
    if (network === 'tcp') streamSettings.tcpSettings = { header: { type: 'none' } };
    if (network === 'xhttp') streamSettings.xhttpSettings = { path: '/api/v1/documents', mode: 'packet-up' };
    outbounds.push({
      protocol: 'vless', tag,
      settings: { vnext: [{ address: server, port, users: [{ id: uuid, encryption: 'none', flow }] }] },
      streamSettings
    });
  }

  function addWsTls({ tag, server, port, path }) {
    outbounds.push({
      protocol: 'vless', tag,
      settings: { vnext: [{ address: server, port, users: [{ id: uuid, encryption: 'none', flow: '' }] }] },
      streamSettings: {
        network: 'ws', security: 'tls',
        wsSettings: { path },
        tlsSettings: { serverName: server, fingerprint: 'chrome' }
      }
    });
  }

  // Reality прямые
  addReality({ tag: `${clientName} - Reality XHTTP`, server: domain, port: 8443, network: 'xhttp' });
  addReality({ tag: `${clientName} - Reality XHTTP 2`, server: domain, port: 8445, network: 'xhttp' });
  addReality({ tag: `${clientName} - Reality Vision`, server: domain, port: 8446, network: 'tcp', flow: 'xtls-rprx-vision' });
  addReality({ tag: `${clientName} - Reality Vision 443`, server: domain, port: 443, network: 'tcp', flow: 'xtls-rprx-vision' });

  // VLESS WS TLS
  addWsTls({ tag: `${clientName} - VLESS WS TLS 443`, server: domain, port: 443, path: '/vless-ws' });
  addWsTls({ tag: `${clientName} - VLESS WS TLS 2053`, server: domain, port: 2053, path: '/vless-ws' });

  // SS2022
  if (ss2022Password) {
    outbounds.push({
      protocol: 'shadowsocks', tag: `${clientName} - SS2022`,
      settings: { servers: [{ address: domain, port: 8448, method: '2022-blake3-aes-128-gcm', password: ss2022Password }] }
    });
  }

  // Прямой незашифрованный VLESS WS (8449) убран — доступ только через nginx с TLS

  // direct + block
  outbounds.push({ protocol: 'freedom', tag: 'direct' }, { protocol: 'blackhole', tag: 'block' });

  const proxyTag = outbounds[0].tag; // первый proxy — дефолтный

  // Валидация профиля роутинга
  const validProfiles = ['full', 'ru-direct', 'ru-split'];
  const routingProfile = validProfiles.includes(profile) ? profile : 'ru-direct';

  return {
    log: { loglevel: 'warning' },
    dns: buildClientDNS(routingProfile),
    ...(routingProfile === 'ru-split' ? {
      fakedns: [{ ipPool: '198.18.0.0/15', poolSize: 65535 }]
    } : {}),
    inbounds: [
      {
        protocol: 'socks', tag: 'socks', listen: '127.0.0.1', port: 10808,
        settings: { auth: 'noauth', udp: true },
        sniffing: { enabled: true, routeOnly: true, destOverride: routingProfile === 'ru-split' ? ['http', 'tls', 'quic', 'fakedns'] : ['http', 'tls', 'quic'] }
      },
      {
        protocol: 'http', tag: 'http', listen: '127.0.0.1', port: 10809,
        settings: { allowTransparent: false },
        sniffing: { enabled: true, routeOnly: true, destOverride: routingProfile === 'ru-split' ? ['http', 'tls', 'quic', 'fakedns'] : ['http', 'tls', 'quic'] }
      }
    ],
    outbounds,
    routing: buildClientRouting(routingProfile, proxyTag),
    remarks: `${clientName} VPN (${routingProfile})`
  };
}

// === КЛИЕНТСКИЕ ПРОФИЛИ РОУТИНГА ===
// Адаптированы под наш сервер (по мотивам профилей Kisspeeker-vpn):
// - full:      всё через VPN
// - ru-direct: RU-сайты напрямью, остальное через VPN (для клиентов в РФ)
// - ru-split:  через VPN только RU/YouTube, остальное напрямую (для клиентов вне РФ)

const RU_SITES = ['domain:ru', 'domain:su', 'domain:xn--p1ai', 'geosite:category-ru'];
const YT_SITES = ['geosite:youtube', 'domain:gvt1.com', 'domain:gvt2.com'];
const PRIVATE_NETS = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8',
  '169.254.0.0/16', 'fd00::/8', 'fe80::/10', '::1/128',
];

function buildClientRouting(profile, proxyTag) {
  const LAN = { type: 'field', ip: PRIVATE_NETS, outboundTag: 'direct' };
  const BT = { type: 'field', protocol: ['bittorrent'], outboundTag: 'direct' };
  const REST = { type: 'field', network: 'tcp,udp', outboundTag: proxyTag };

  switch (profile) {
    case 'ru-direct':
      return {
        domainStrategy: 'IPIfNonMatch',
        rules: [
          LAN,
          { type: 'field', domain: RU_SITES, outboundTag: 'direct' },
          { type: 'field', ip: ['geoip:ru'], outboundTag: 'direct' },
          BT,
          REST,
        ],
      };
    case 'ru-split':
      return {
        domainStrategy: 'IPIfNonMatch',
        rules: [
          LAN,
          { type: 'field', domain: [...YT_SITES, ...RU_SITES], outboundTag: proxyTag },
          { type: 'field', ip: ['geoip:ru'], outboundTag: proxyTag },
          BT,
          { type: 'field', network: 'tcp,udp', outboundTag: 'direct' },
        ],
      };
    case 'full':
    default:
      return {
        domainStrategy: 'AsIs',
        rules: [LAN, BT, REST],
      };
  }
}

function buildClientDNS(profile) {
  if (profile === 'ru-split') {
    return {
      queryStrategy: 'UseIPv4',
      servers: [
        { address: 'fakedns', domains: [...YT_SITES, ...RU_SITES] },
        'https://8.8.8.8/dns-query',
      ],
    };
  }
  if (profile === 'ru-direct') {
    return {
      hosts: { 'common.dot.dns.yandex.net': '77.88.8.8' },
      servers: [
        'https://1.1.1.1/dns-query',
        { address: 'https://common.dot.dns.yandex.net/dns-query', domains: RU_SITES, skipFallback: true },
      ],
    };
  }
  return { servers: ['https://1.1.1.1/dns-query'] };
}

// === УТИЛИТЫ ДЛЯ PLAIN TEXT ССЫЛОК ===

function generateVlessLink({ name, uuid, serverIp, port, network, security, publicKey = '', shortId = '', sni = '', flow = '', path = '', serviceName = '' }) {
  const params = new URLSearchParams({ encryption: 'none', type: network });
  if (security) params.append('security', security);
  if (flow) params.append('flow', flow);
  if (sni) params.append('sni', sni);
  if (publicKey) params.append('pbk', publicKey);
  if (shortId) params.append('sid', shortId);
  if (path) params.append('path', path);
  if (serviceName) params.append('serviceName', serviceName);
  if (security === 'reality') params.append('fp', 'firefox');
  if (security === 'tls') { params.append('fp', 'chrome'); params.append('fragment', '1'); params.append('fragment_fakedns', '1'); }
  return `vless://${uuid}@${serverIp}:${port}?${params.toString()}#${encodeURIComponent(name)}`;
}

function generateShadowsocksLink({ name, password, serverIp, port, method }) {
  const userInfo = `${method}:${password}`;
  const userInfoBase64 = Buffer.from(userInfo).toString('base64').replace(/=+$/, '');
  return `ss://${userInfoBase64}@${serverIp}:${port}#${encodeURIComponent(name)}`;
}

function generateHysteria2Link({ name, password, serverIp, port, obfs = null }) {
  const singlePort = port.includes('-') ? port.split('-')[0] : port;
  const encodedPassword = encodeURIComponent(password);
  let link = `hysteria2://${encodedPassword}@${serverIp}:${singlePort}`;
  if (obfs) {
    const params = new URLSearchParams({ obfs: obfs.type, 'obfs-password': obfs.password });
    link += `?${params.toString()}`;
  }
  return link + `#${encodeURIComponent(name)}`;
}

export function subscriptionToBase64(subscription) {
  return Buffer.from(subscription.nodes.join('\n')).toString('base64');
}

export function subscriptionToJSON(subscription) {
  return JSON.stringify(subscription, null, 2);
}

export default { generateSubscription, generateXrayConfig, subscriptionToBase64, subscriptionToJSON };
