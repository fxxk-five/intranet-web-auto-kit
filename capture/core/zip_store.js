(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AiPackZip = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CRC_TABLE = (function () {
    var tbl = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[n] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function toUtf8Bytes(input) {
    if (input instanceof Uint8Array) return input;
    var str = String(input == null ? '' : input);
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(str, 'utf8'));
    }
    throw new Error('当前环境缺少 TextEncoder/Buffer');
  }

  function dosDateTime(date) {
    var d = date instanceof Date ? date : new Date();
    var yr = Math.max(1980, d.getFullYear()) - 1980;
    var dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
    var dosDate = ((yr & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
    return { dosTime: dosTime, dosDate: dosDate };
  }

  // 零依赖标准 ZIP（STORE 模式 + UTF-8 文件名标记 0x0800），兼容 Windows/Edge/Chrome/Python/7-Zip
  function buildZip(filesMap, rootPrefix) {
    var prefix = rootPrefix ? String(rootPrefix).replace(/\/+$/, '') + '/' : '';
    var dt = dosDateTime(new Date());
    var localParts = [];
    var centralParts = [];
    var offset = 0;
    var count = 0;

    filesMap.forEach(function (content, relPath) {
      var nameStr = prefix + String(relPath).replace(/^\/+/, '').replace(/\\/g, '/');
      var nameBytes = toUtf8Bytes(nameStr);
      var dataBytes = toUtf8Bytes(content);
      var crc = crc32(dataBytes);
      var size = dataBytes.length;

      // Local File Header (30 + nameLen)
      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);      // version needed 2.0
      lv.setUint16(6, 0x0800, true);  // UTF-8 filename flag
      lv.setUint16(8, 0, true);       // compression: 0 (STORE)
      lv.setUint16(10, dt.dosTime, true);
      lv.setUint16(12, dt.dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      localParts.push(lh, dataBytes);

      // Central Directory Header (46 + nameLen)
      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dt.dosTime, true);
      cv.setUint16(14, dt.dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      centralParts.push(ch);
      offset += lh.length + size;
      count += 1;
    });

    var centralSize = 0;
    for (var i = 0; i < centralParts.length; i++) centralSize += centralParts[i].length;

    // End of Central Directory Record (22 bytes)
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, count, true);
    ev.setUint16(10, count, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    var totalLen = offset + centralSize + 22;
    var out = new Uint8Array(totalLen);
    var pos = 0;
    for (var l = 0; l < localParts.length; l++) {
      out.set(localParts[l], pos);
      pos += localParts[l].length;
    }
    for (var c = 0; c < centralParts.length; c++) {
      out.set(centralParts[c], pos);
      pos += centralParts[c].length;
    }
    out.set(eocd, pos);
    return out;
  }

  return {
    crc32: crc32,
    buildZip: buildZip,
  };
});
