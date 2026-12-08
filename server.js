// 个人用 VLESS over WebSocket + XHTTP 代理，纯 Node 实现，不下载任何外部程序。
// 环境变量：
//   u        必填，你的 UUID，也可以写成 UUID
//   WS_PATH  默认 /
//   xhttp    默认 1，全部走 XHTTP；填 0 全部走 WS
//   h3       默认 0；填 1 时 XHTTP 全局用 HTTP/3
//   XHTTP_PATH   默认 xhttp-<UUID前8位>
//   XHTTP_HOST   XHTTP 链接里的域名，默认跟订阅域名一样
//   XHTTP_ALPN   仅兼容旧配置，控制 h2 组的 ALPN
//   SUB_HOST 订阅里用的域名，默认取请求的 Host
//   SUB_PAGE_PATH 订阅链接页面的路径，默认 /<UUID>；只改页面，不改 /<UUID>/sub 内容地址
//   优选相关沿用 CFnew 的变量名：yx、yxURL、epd、epi、egi、ipv4、ipv6、
//   ispMobile、ispUnicom、ispTelecom、dkby、yxby，说明见 preferred.js 和 README
// 订阅：https://<域名>/<UUID>/sub ，加 ?target=clash、?target=singbox 或 ?target=singbox-ws 换格式，默认 base64。
const http = require('http');
const net = require('net');
const dgram = require('dgram');
const { WebSocketServer, createWebSocketStream } = require('ws');

// 和 CFnew 一样认 u，也认 UUID
const UUID = (process.env.u || process.env.U || process.env.UUID || '').trim().toLowerCase();
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(UUID)) {
  console.error('环境变量 u（或 UUID）缺失或格式不对');
  process.exit(1);
}
const UUID_BYTES = Buffer.from(UUID.replace(/-/g, ''), 'hex');
const PORT = Number(process.env.PORT || 3000);
const WS_PATH = process.env.WS_PATH || '/';
const EARLY_DATA = 2048;

const { buildNodes } = require('./preferred');
const { parseHeader } = require('./vless');
const { createXhttpHandler, normalizeXhttpPath } = require('./xhttp');

const XHTTP_ENABLE = envFlag(process.env.xhttp ?? process.env.XHTTP ?? process.env.XHTTP_ENABLE, true);
const H3_ENABLE = h3Flag();
const XHTTP_PATH = normalizeXhttpPath(process.env.XHTTP_PATH || `xhttp-${UUID.slice(0, 8)}`);
const XHTTP_HOST = (process.env.XHTTP_HOST || '').trim();
const XHTTP_ALPN = H3_ENABLE ? 'h3' : normalizeAlpn(process.env.XHTTP_ALPN || 'h2,http/1.1');
const xhttpHandler = XHTTP_ENABLE ? createXhttpHandler({ uuidBytes: UUID_BYTES, path: XHTTP_PATH }) : null;
const SUB_PAGE_PATH = normalizeSubPagePath(process.env.SUB_PAGE_PATH || process.env.PAGE_PATH || process.env.sub_page_path || process.env.page_path);
if (SUB_PAGE_PATH === `/${UUID}/sub`) {
  console.error('SUB_PAGE_PATH 不能和订阅内容地址 /<UUID>/sub 相同');
  process.exit(1);
}
if (XHTTP_ENABLE && (SUB_PAGE_PATH === `/${XHTTP_PATH}` || SUB_PAGE_PATH.startsWith(`/${XHTTP_PATH}/`))) {
  console.error('SUB_PAGE_PATH 不能和 XHTTP_PATH 冲突');
  process.exit(1);
}

function envFlag(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return !/^(no|false|0|off)$/i.test(String(value).trim());
}

function h3Flag() {
  const raw = process.env.h3 ?? process.env.H3;
  if (raw !== undefined && String(raw).trim() !== '') return envFlag(raw, false);
  return String(process.env.XHTTP_ALPN || '').toLowerCase().split(',').map((s) => s.trim()).includes('h3');
}

function normalizeSubPagePath(value) {
  const raw = String(value || '').trim();
  if (!raw) return `/${UUID}`;
  if (/[?#\s]/.test(raw)) {
    console.error('SUB_PAGE_PATH 不能包含空格、? 或 #');
    process.exit(1);
  }
  let path = raw.startsWith('/') ? raw : `/${raw}`;
  path = path.replace(/\/+$/, '') || '/';
  if (path === '/healthz') {
    console.error('SUB_PAGE_PATH 不能是 /healthz');
    process.exit(1);
  }
  return path;
}

function normalizeAlpn(value) {
  const out = [];
  for (const part of String(value).split(',')) {
    const p = part.trim().toLowerCase();
    if ((p === 'h2' || p === 'http/1.1') && !out.includes(p)) out.push(p);
  }
  return out.length ? out.join(',') : 'h2,http/1.1';
}

// ---------- 订阅格式 ----------

function wsLink(n, host) {
  const q = n.tls
    ? { encryption: 'none', security: 'tls', sni: host, fp: 'chrome', type: 'ws', host, path: `${WS_PATH}?ed=${EARLY_DATA}` }
    : { encryption: 'none', security: 'none', type: 'ws', host, path: `${WS_PATH}?ed=${EARLY_DATA}` };
  const server = net.isIPv6(n.server) ? `[${n.server}]` : n.server;
  return `vless://${UUID}@${server}:${n.port}?${new URLSearchParams(q)}#${encodeURIComponent(n.name)}`;
}

function xhttpLink(n, host) {
  const xhost = XHTTP_HOST || host;
  const suffix = H3_ENABLE ? 'XHTTP-H3' : 'XHTTP';
  const q = {
    encryption: 'none',
    security: n.tls ? 'tls' : 'none',
    type: 'xhttp',
    host: xhost,
    path: `/${XHTTP_PATH}`,
    mode: 'packet-up',
  };
  if (n.tls) {
    q.sni = xhost;
    q.fp = 'chrome';
    q.alpn = XHTTP_ALPN;
  }
  const server = net.isIPv6(n.server) ? `[${n.server}]` : n.server;
  return `vless://${UUID}@${server}:${n.port}?${new URLSearchParams(q)}#${encodeURIComponent(`${n.name}-${suffix}`)}`;
}

function clashConfig(nodes, host) {
  const j = JSON.stringify;
  const xhost = XHTTP_HOST || host;
  // mihomo 的 xhttp 只按单一代际配置：h3 优先，其次 h2，最后 http/1.1。
  const mihomoAlpn = H3_ENABLE ? ['h3'] : (XHTTP_ALPN.includes('h2') ? ['h2'] : ['http/1.1']);
  const proxies = [];
  for (const n of nodes) {
    if (XHTTP_ENABLE) {
      if (H3_ENABLE && !n.tls) continue;
      proxies.push({
        name: `${n.name}-${H3_ENABLE ? 'XHTTP-H3' : 'XHTTP'}`, type: 'vless', server: n.server, port: n.port, uuid: UUID, udp: true,
        ...(n.tls ? { tls: true, servername: xhost, 'client-fingerprint': 'chrome', alpn: mihomoAlpn } : { tls: false }),
        network: 'xhttp', encryption: '',
        'xhttp-opts': { host: xhost, path: `/${XHTTP_PATH}`, mode: 'packet-up' },
      });
    } else {
      proxies.push({
        name: n.name, type: 'vless', server: n.server, port: n.port, uuid: UUID, udp: true,
        ...(n.tls ? { tls: true, servername: host, 'client-fingerprint': 'chrome' } : { tls: false }), network: 'ws',
        'ws-opts': { path: WS_PATH, headers: { Host: host }, 'max-early-data': EARLY_DATA, 'early-data-header-name': 'Sec-WebSocket-Protocol' },
      });
    }
  }
  const proxyLines = proxies.map((p) => `  - ${j(p)}`).join('\n');
  const names = proxies.map((p) => j(p.name)).join(', ');
  return `mixed-port: 7890
allow-lan: false
mode: rule
log-level: info
ipv6: false
dns:
  enable: true
  ipv6: false
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  default-nameserver: [223.5.5.5, 119.29.29.29]
  nameserver: ['https://223.5.5.5/dns-query', 'https://doh.pub/dns-query']
proxies:
${proxyLines}
proxy-groups:
  - {name: 节点选择, type: select, proxies: [自动选择, ${names}]}
  - {name: 自动选择, type: url-test, url: 'https://www.gstatic.com/generate_204', interval: 300, tolerance: 50, proxies: [${names}]}
rules:
  - GEOIP,LAN,DIRECT,no-resolve
  - GEOSITE,cn,DIRECT
  - GEOIP,CN,DIRECT
  - MATCH,节点选择
`;
}

function singboxConfig(nodes, host, useXhttp = XHTTP_ENABLE) {
  const xhost = XHTTP_HOST || host;
  const activeNodes = useXhttp && H3_ENABLE ? nodes.filter((n) => n.tls) : nodes;
  const alpn = H3_ENABLE ? ['h3'] : XHTTP_ALPN.split(',');
  const outbounds = activeNodes.map((n) => {
    const suffix = useXhttp ? (H3_ENABLE ? '-XHTTP-H3' : '-XHTTP') : '';
    const tls = n.tls
      ? {
        enabled: true,
        server_name: useXhttp ? xhost : host,
        ...(useXhttp && H3_ENABLE ? {} : { utls: { enabled: true, fingerprint: 'chrome' } }),
        ...(useXhttp ? { alpn } : {}),
      }
      : {};
    const transport = useXhttp
      ? { type: 'xhttp', host: xhost, path: `/${XHTTP_PATH}`, mode: 'packet-up' }
      : { type: 'ws', path: WS_PATH, headers: { Host: host }, max_early_data: EARLY_DATA, early_data_header_name: 'Sec-WebSocket-Protocol' };
    return {
      type: 'vless', tag: `${n.name}${suffix}`, server: n.server, server_port: n.port, uuid: UUID,
      ...(n.tls ? { tls } : {}),
      transport,
    };
  });
  const tags = outbounds.map((o) => o.tag);
  const rs = (tag, repo) => ({ tag, type: 'remote', format: 'binary', url: `https://raw.githubusercontent.com/SagerNet/${repo}/rule-set/${tag}.srs`, download_detour: '节点选择' });
  return JSON.stringify({
    log: { level: 'warn' },
    dns: {
      servers: [
        { type: 'https', tag: 'remote', server: '1.1.1.1', detour: '节点选择' },
        { type: 'https', tag: 'local', server: '223.5.5.5' },
      ],
      rules: [{ rule_set: 'geosite-cn', server: 'local' }],
      final: 'remote',
      strategy: 'ipv4_only',
    },
    inbounds: [
      { type: 'tun', tag: 'tun-in', address: ['172.19.0.1/30'], auto_route: true, strict_route: true },
      { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 2080 },
    ],
    outbounds: [
      { type: 'selector', tag: '节点选择', outbounds: ['自动选择', ...tags] },
      { type: 'urltest', tag: '自动选择', outbounds: tags, url: 'https://www.gstatic.com/generate_204', interval: '5m', tolerance: 50 },
      ...outbounds,
      { type: 'direct', tag: 'direct' },
    ],
    route: {
      rule_set: [rs('geosite-cn', 'sing-geosite'), rs('geoip-cn', 'sing-geoip')],
      rules: [
        { action: 'sniff' },
        { protocol: 'dns', action: 'hijack-dns' },
        { ip_is_private: true, outbound: 'direct' },
        { rule_set: ['geosite-cn', 'geoip-cn'], outbound: 'direct' },
      ],
      final: '节点选择',
      auto_detect_interface: true,
      default_domain_resolver: 'local',
    },
  }, null, 2);
}

function pickFormat(url) {
  const t = (url.searchParams.get('target') || 'base64').toLowerCase();
  if (['clash', 'clashr', 'stash', 'meta', 'clashmeta', 'mihomo'].includes(t)) return 'clash';
  if (['singbox', 'sing-box', 'karing'].includes(t)) return 'singbox';
  if (['singbox-ws', 'sing-box-ws', 'singbox-official', 'sing-box-official'].includes(t)) return 'singbox-ws';
  if (t === 'raw') return 'raw';
  return 'base64';
}

// ---------- HTTP ----------

// 订阅里写的域名：SUB_HOST 优先，否则从请求头里找第一个像域名的值。
// 不读 HOST，Enzonic 这类平台会把 HOST 设成监听地址 0.0.0.0。
function requestHost(req) {
  if (process.env.SUB_HOST) return process.env.SUB_HOST.trim();
  const fwd = (req.headers.forwarded || '').match(/host="?([^;,"]+)/i);
  const candidates = [req.headers['x-forwarded-host'], req.headers['x-original-host'], fwd && fwd[1], req.headers[':authority'], req.headers.host];
  for (const c of candidates) {
    const h = String(c || '').split(',')[0].trim().replace(/:\d+$/, '');
    if (h && !net.isIP(h) && h !== 'localhost') return h;
  }
  return String(req.headers.host || '').replace(/:\d+$/, '');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (xhttpHandler) {
    try {
      if (xhttpHandler.handle(req, res, url)) return;
    } catch (err) {
      console.error('xhttp error:', err.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('xhttp error');
      }
      return;
    }
  }
  const host = requestHost(req);
  if (url.pathname === SUB_PAGE_PATH) {
    const base = `https://${host}/${UUID}/sub`;
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    const mode = !XHTTP_ENABLE ? 'VLESS + WS' : (H3_ENABLE ? 'VLESS + XHTTP (HTTP/3)' : 'VLESS + XHTTP (h2/http1.1)');
    const extra = XHTTP_ENABLE
      ? `\n当前订阅：${mode}。\nXHTTP 路径：/${XHTTP_PATH}${H3_ENABLE ? '；h3 只保留 TLS 节点' : ''}。\nKaring 等支持 XHTTP 的 sing-box 分支用 ?target=singbox；官方 sing-box 用 ?target=singbox-ws（仅 WS）。\n`
      : `\n当前订阅：${mode}。\n`;
    res.end(`通用订阅（v2rayN、Karing、Shadowrocket 等）\n${base}\n\nClash / mihomo\n${base}?target=clash\n\nKaring / sing-box（${XHTTP_ENABLE ? 'XHTTP' : 'WS'}）\n${base}?target=singbox\n\n官方 sing-box（仅 WS）\n${base}?target=singbox-ws\n${extra}`);
    return;
  }
  if (url.pathname === `/${UUID}/sub`) {
    const nodes = await buildNodes(host);
    if (!nodes.length) nodes.push({ name: '所有节点获取失败', server: '127.0.0.1', port: 80, tls: false });
    const fmt = pickFormat(url);
    const headers = { 'cache-control': 'no-store, no-cache, must-revalidate, max-age=0', 'profile-update-interval': '6' };
    let body;
    if (fmt === 'clash') { headers['content-type'] = 'text/yaml; charset=utf-8'; body = clashConfig(nodes, host); }
    else if (fmt === 'singbox') { headers['content-type'] = 'application/json; charset=utf-8'; body = singboxConfig(nodes, host, XHTTP_ENABLE); }
    else if (fmt === 'singbox-ws') { headers['content-type'] = 'application/json; charset=utf-8'; body = singboxConfig(nodes, host, false); }
    else {
      const activeNodes = XHTTP_ENABLE && H3_ENABLE ? nodes.filter((n) => n.tls) : nodes;
      const links = activeNodes.map((n) => (XHTTP_ENABLE ? xhttpLink(n, host) : wsLink(n, host)));
      const text = links.join('\n');
      headers['content-type'] = 'text/plain; charset=utf-8';
      body = fmt === 'raw' ? text + '\n' : Buffer.from(text).toString('base64');
    }
    res.writeHead(200, headers);
    res.end(body);
    return;
  }
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('running\n');
});

// ---------- VLESS ----------

const wss = new WebSocketServer({
  noServer: true,
  perMessageDeflate: false,
  // 早期数据放在 Sec-WebSocket-Protocol 里，握手时原样回给客户端
  handleProtocols: (protocols) => protocols.values().next().value || false,
});
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== WS_PATH) { socket.destroy(); return; }
  let early = null;
  const proto = req.headers['sec-websocket-protocol'];
  if (proto) {
    try {
      const b = Buffer.from(proto.split(',')[0].trim(), 'base64url');
      if (b.length >= 24 && b.subarray(1, 17).equals(UUID_BYTES)) early = b;
    } catch {}
  }
  wss.handleUpgrade(req, socket, head, (ws) => handleVless(ws, early));
});

function handleVless(ws, early) {
  ws.on('error', () => {});
  const start = (buf) => {
    const h = parseHeader(buf, UUID_BYTES);
    if (!h || h.error || h.needMore) { ws.close(); return; }
    const resp = Buffer.from([h.version, 0]);

    if (h.cmd === 1) {
      // 先暂停 ws，连上目标前收到的数据留在缓冲里
      const duplex = createWebSocketStream(ws);
      duplex.pause();
      duplex.on('error', () => remote.destroy());
      const remote = net.connect({ host: h.host, port: h.port }, () => {
        if (h.rest.length) remote.write(h.rest);
        let first = true;
        remote.on('data', (d) => {
          if (first) { first = false; duplex.write(Buffer.concat([resp, d])); }
          else duplex.write(d);
        });
        remote.on('end', () => duplex.end());
        duplex.pipe(remote);
        duplex.resume();
      });
      remote.setNoDelay(true);
      remote.on('error', () => duplex.destroy());
      ws.on('close', () => remote.destroy());
      return;
    }

    if (h.cmd === 2) {
      // UDP：VLESS 里每个包前面带 2 字节长度，这里只放行 53 端口的 DNS
      if (h.port !== 53) { ws.close(); return; }
      const sock = dgram.createSocket(net.isIPv6(h.host) ? 'udp6' : 'udp4');
      let sentResp = false;
      let pending = Buffer.alloc(0);
      const sendPackets = (data) => {
        pending = Buffer.concat([pending, data]);
        while (pending.length >= 2) {
          const len = pending.readUInt16BE(0);
          if (pending.length < 2 + len) break;
          sock.send(pending.subarray(2, 2 + len), h.port, h.host);
          pending = pending.subarray(2 + len);
        }
      };
      sock.on('message', (d) => {
        const lenBuf = Buffer.alloc(2); lenBuf.writeUInt16BE(d.length);
        const out = sentResp ? Buffer.concat([lenBuf, d]) : Buffer.concat([resp, lenBuf, d]);
        sentResp = true;
        if (ws.readyState === 1) ws.send(out);
      });
      sock.on('error', () => ws.close());
      ws.on('message', (m) => sendPackets(Buffer.from(m)));
      ws.on('close', () => sock.close());
      if (h.rest.length) sendPackets(h.rest);
      return;
    }

    ws.close();
  };
  if (early) start(early);
  else ws.once('message', (m) => start(Buffer.from(m)));
}

server.listen(PORT, '0.0.0.0', () => {
  const mode = XHTTP_ENABLE ? `xhttp ${H3_ENABLE ? 'h3' : 'h2/http1.1'} /${XHTTP_PATH}` : `ws ${WS_PATH}`;
  console.log(`listening on ${PORT}, ${mode}`);
});
