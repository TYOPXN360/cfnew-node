'use strict';

// VLESS 请求头解析，WS 和 XHTTP 共用。
// 返回：
//   { needMore: true }                         数据还不够，继续收
//   { error: 'uuid' | 'atyp' | 'host' }        非法
//   { version, cmd, port, host, rest, headerLength } 完整
function parseHeader(buf, uuidBytes) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 18) return { needMore: true };
  if (!buf.subarray(1, 17).equals(uuidBytes)) return { error: 'uuid' };

  const addLen = buf[17];
  let i = 18;
  if (buf.length < i + addLen + 4) return { needMore: true }; // cmd + port + atyp
  i += addLen;

  const cmd = buf[i++];
  const port = buf.readUInt16BE(i);
  i += 2;
  const atyp = buf[i++];

  let host;
  if (atyp === 1) {
    if (buf.length < i + 4) return { needMore: true };
    host = `${buf[i]}.${buf[i + 1]}.${buf[i + 2]}.${buf[i + 3]}`;
    i += 4;
  } else if (atyp === 2) {
    if (buf.length < i + 1) return { needMore: true };
    const len = buf[i++];
    if (buf.length < i + len) return { needMore: true };
    host = buf.subarray(i, i + len).toString('utf8');
    i += len;
  } else if (atyp === 3) {
    if (buf.length < i + 16) return { needMore: true };
    const parts = [];
    for (let k = 0; k < 8; k++) parts.push(buf.readUInt16BE(i + k * 2).toString(16));
    host = parts.join(':');
    i += 16;
  } else {
    return { error: 'atyp' };
  }

  if (!host) return { error: 'host' };
  return { version: buf[0], cmd, port, host, rest: buf.subarray(i), headerLength: i };
}

module.exports = { parseHeader };
