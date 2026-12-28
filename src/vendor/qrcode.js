//---------------------------------------------------------------------
//
// QR Code Generator for JavaScript
//
// Copyright (c) 2009 Kazuhiko Arase
//
// URL: http://www.d-project.com/
//
// Licensed under the MIT license:
//  http://www.opensource.org/licenses/mit-license.php
//
// The word 'QR Code' is registered trademark of
// DENSO WAVE INCORPORATED
//  http://www.denso-wave.com/qrcode/faqpatent-e.html
//
//---------------------------------------------------------------------
import { QRUtil, QRMode, createData, qrBitBuffer } from '../v5/qr-encoding.js';
import { QRRSBlock, QRErrorCorrectionLevel } from '../v5/qr-blocks.js';
import { installRenderers, base64DecodeInputStream } from '../v5/qr-output.js';
const setupPositionProbePattern = function (grid, row, col) {
    for (let r = -1; r <= 7; r += 1) {
        if (row + r <= -1 || grid._moduleCount <= row + r)
            continue;
        for (let c = -1; c <= 7; c += 1) {
            if (col + c <= -1 || grid._moduleCount <= col + c)
                continue;
            if ((0 <= r && r <= 6 && (c == 0 || c == 6)) ||
                (0 <= c && c <= 6 && (r == 0 || r == 6)) ||
                (2 <= r && r <= 4 && 2 <= c && c <= 4)) {
                grid._modules[row + r][col + c] = true;
            }
            else {
                grid._modules[row + r][col + c] = false;
            }
        }
    }
};
const setupTimingPattern = function (grid) {
    for (let r = 8; r < grid._moduleCount - 8; r += 1) {
        if (grid._modules[r][6] != null) {
            continue;
        }
        grid._modules[r][6] = r % 2 == 0;
    }
    for (let c = 8; c < grid._moduleCount - 8; c += 1) {
        if (grid._modules[6][c] != null) {
            continue;
        }
        grid._modules[6][c] = c % 2 == 0;
    }
};
const setupPositionAdjustPattern = function (grid) {
    const pos = QRUtil.getPatternPosition(grid._typeNumber);
    for (let i = 0; i < pos.length; i += 1) {
        for (let j = 0; j < pos.length; j += 1) {
            const row = pos[i];
            const col = pos[j];
            if (grid._modules[row][col] != null) {
                continue;
            }
            for (let r = -2; r <= 2; r += 1) {
                for (let c = -2; c <= 2; c += 1) {
                    if (r == -2 || r == 2 || c == -2 || c == 2 || (r == 0 && c == 0)) {
                        grid._modules[row + r][col + c] = true;
                    }
                    else {
                        grid._modules[row + r][col + c] = false;
                    }
                }
            }
        }
    }
};
const setupTypeNumber = function (grid, test) {
    const bits = QRUtil.getBCHTypeNumber(grid._typeNumber);
    for (let i = 0; i < 18; i += 1) {
        const mod = !test && ((bits >> i) & 1) == 1;
        grid._modules[Math.floor(i / 3)][(i % 3) + grid._moduleCount - 8 - 3] = mod;
    }
    for (let i = 0; i < 18; i += 1) {
        const mod = !test && ((bits >> i) & 1) == 1;
        grid._modules[(i % 3) + grid._moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
    }
};
const setupTypeInfo = function (grid, test, maskPattern) {
    const data = (grid._errorCorrectionLevel << 3) | maskPattern;
    const bits = QRUtil.getBCHTypeInfo(data);
    // vertical
    for (let i = 0; i < 15; i += 1) {
        const mod = !test && ((bits >> i) & 1) == 1;
        if (i < 6) {
            grid._modules[i][8] = mod;
        }
        else if (i < 8) {
            grid._modules[i + 1][8] = mod;
        }
        else {
            grid._modules[grid._moduleCount - 15 + i][8] = mod;
        }
    }
    // horizontal
    for (let i = 0; i < 15; i += 1) {
        const mod = !test && ((bits >> i) & 1) == 1;
        if (i < 8) {
            grid._modules[8][grid._moduleCount - i - 1] = mod;
        }
        else if (i < 9) {
            grid._modules[8][15 - i - 1 + 1] = mod;
        }
        else {
            grid._modules[8][15 - i - 1] = mod;
        }
    }
    // fixed module
    grid._modules[grid._moduleCount - 8][8] = !test;
};
const mapData = function (grid, data, maskPattern) {
    let inc = -1;
    let row = grid._moduleCount - 1;
    let bitIndex = 7;
    let byteIndex = 0;
    const maskFunc = QRUtil.getMaskFunction(maskPattern);
    for (let col = grid._moduleCount - 1; col > 0; col -= 2) {
        if (col == 6)
            col -= 1;
        while (true) {
            for (let c = 0; c < 2; c += 1) {
                if (grid._modules[row][col - c] == null) {
                    let dark = false;
                    if (byteIndex < data.length) {
                        dark = ((data[byteIndex] >>> bitIndex) & 1) == 1;
                    }
                    const mask = maskFunc(row, col - c);
                    if (mask) {
                        dark = !dark;
                    }
                    grid._modules[row][col - c] = dark;
                    bitIndex -= 1;
                    if (bitIndex == -1) {
                        byteIndex += 1;
                        bitIndex = 7;
                    }
                }
            }
            row += inc;
            if (row < 0 || grid._moduleCount <= row) {
                row -= inc;
                inc = -inc;
                break;
            }
        }
    }
};
//---------------------------------------------------------------------
// qrcode
//---------------------------------------------------------------------
/**
 * qrcode
 * @param typeNumber 1 to 40
 * @param errorCorrectionLevel 'L','M','Q','H'
 */
export const qrcode = function (typeNumber, errorCorrectionLevel) {
    const grid = {
        _typeNumber: typeNumber,
        _errorCorrectionLevel: QRErrorCorrectionLevel[errorCorrectionLevel],
        _modules: [],
        _moduleCount: 0,
        _dataCache: null,
        _dataList: [],
    };
    const _this = {};
    const makeImpl = function (test, maskPattern) {
        grid._moduleCount = grid._typeNumber * 4 + 17;
        grid._modules = (function (moduleCount) {
            const modules = new Array(moduleCount);
            for (let row = 0; row < moduleCount; row += 1) {
                modules[row] = new Array(moduleCount);
                for (let col = 0; col < moduleCount; col += 1) {
                    modules[row][col] = null;
                }
            }
            return modules;
        })(grid._moduleCount);
        setupPositionProbePattern(grid, 0, 0);
        setupPositionProbePattern(grid, grid._moduleCount - 7, 0);
        setupPositionProbePattern(grid, 0, grid._moduleCount - 7);
        setupPositionAdjustPattern(grid);
        setupTimingPattern(grid);
        setupTypeInfo(grid, test, maskPattern);
        if (grid._typeNumber >= 7) {
            setupTypeNumber(grid, test);
        }
        if (grid._dataCache == null) {
            grid._dataCache = createData(grid._typeNumber, grid._errorCorrectionLevel, grid._dataList);
        }
        mapData(grid, grid._dataCache, maskPattern);
    };
    const getBestMaskPattern = function () {
        let minLostPoint = 0;
        let pattern = 0;
        for (let i = 0; i < 8; i += 1) {
            makeImpl(true, i);
            const lostPoint = QRUtil.getLostPoint(_this);
            if (i == 0 || minLostPoint > lostPoint) {
                minLostPoint = lostPoint;
                pattern = i;
            }
        }
        return pattern;
    };
    _this.addData = function (data, mode) {
        mode = mode || 'Byte';
        let newData = null;
        switch (mode) {
            case 'Numeric':
                newData = qrNumber(data);
                break;
            case 'Alphanumeric':
                newData = qrAlphaNum(data);
                break;
            case 'Byte':
                newData = qr8BitByte(data);
                break;
            case 'Kanji':
                newData = qrKanji(data);
                break;
            default:
                throw 'mode:' + mode;
        }
        grid._dataList.push(newData);
        grid._dataCache = null;
    };
    _this.isDark = function (row, col) {
        if (row < 0 || grid._moduleCount <= row || col < 0 || grid._moduleCount <= col) {
            throw row + ',' + col;
        }
        return grid._modules[row][col];
    };
    _this.getModuleCount = function () {
        return grid._moduleCount;
    };
    _this.make = function () {
        if (grid._typeNumber < 1) {
            let typeNumber = 1;
            for (; typeNumber < 40; typeNumber++) {
                const rsBlocks = QRRSBlock.getRSBlocks(typeNumber, grid._errorCorrectionLevel);
                const buffer = qrBitBuffer();
                for (let i = 0; i < grid._dataList.length; i++) {
                    const data = grid._dataList[i];
                    buffer.put(data.getMode(), 4);
                    buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber));
                    data.write(buffer);
                }
                let totalDataCount = 0;
                for (let i = 0; i < rsBlocks.length; i++) {
                    totalDataCount += rsBlocks[i].dataCount;
                }
                if (buffer.getLengthInBits() <= totalDataCount * 8) {
                    break;
                }
            }
            grid._typeNumber = typeNumber;
        }
        makeImpl(false, getBestMaskPattern());
    };
    installRenderers(_this);
    return _this;
};
//---------------------------------------------------------------------
// qrcode.stringToBytes
//---------------------------------------------------------------------
qrcode.stringToBytes = function (s) {
    const bytes = [];
    for (let i = 0; i < s.length; i += 1) {
        const c = s.charCodeAt(i);
        bytes.push(c & 0xff);
    }
    return bytes;
};
//---------------------------------------------------------------------
// qrcode.createStringToBytes
//---------------------------------------------------------------------
/**
 * @param unicodeData base64 string of byte array.
 * [16bit Unicode],[16bit Bytes], ...
 * @param numChars
 */
qrcode.createStringToBytes = function (unicodeData, numChars) {
    // create conversion map.
    const unicodeMap = (function () {
        const bin = base64DecodeInputStream(unicodeData);
        const read = function () {
            const b = bin.read();
            if (b == -1)
                throw 'eof';
            return b;
        };
        let count = 0;
        const unicodeMap = {};
        while (true) {
            const b0 = bin.read();
            if (b0 == -1)
                break;
            const b1 = read();
            const b2 = read();
            const b3 = read();
            const k = String.fromCharCode((b0 << 8) | b1);
            const v = (b2 << 8) | b3;
            unicodeMap[k] = v;
            count += 1;
        }
        if (count != numChars) {
            throw count + ' != ' + numChars;
        }
        return unicodeMap;
    })();
    const unknownChar = '?'.charCodeAt(0);
    return function (s) {
        const bytes = [];
        for (let i = 0; i < s.length; i += 1) {
            const c = s.charCodeAt(i);
            if (c < 128) {
                bytes.push(c);
            }
            else {
                const b = unicodeMap[s.charAt(i)];
                if (typeof b == 'number') {
                    if ((b & 0xff) == b) {
                        // 1byte
                        bytes.push(b);
                    }
                    else {
                        // 2bytes
                        bytes.push(b >>> 8);
                        bytes.push(b & 0xff);
                    }
                }
                else {
                    bytes.push(unknownChar);
                }
            }
        }
        return bytes;
    };
};
const qrNumber = function (data) {
    const _mode = QRMode.MODE_NUMBER;
    const _data = data;
    const _this = {};
    _this.getMode = function () {
        return _mode;
    };
    _this.getLength = function () {
        return _data.length;
    };
    _this.write = function (buffer) {
        const data = _data;
        let i = 0;
        while (i + 2 < data.length) {
            buffer.put(strToNum(data.substring(i, i + 3)), 10);
            i += 3;
        }
        if (i < data.length) {
            if (data.length - i == 1) {
                buffer.put(strToNum(data.substring(i, i + 1)), 4);
            }
            else if (data.length - i == 2) {
                buffer.put(strToNum(data.substring(i, i + 2)), 7);
            }
        }
    };
    const strToNum = function (s) {
        let num = 0;
        for (let i = 0; i < s.length; i += 1) {
            num = num * 10 + chatToNum(s.charAt(i));
        }
        return num;
    };
    const chatToNum = function (c) {
        if ('0' <= c && c <= '9') {
            return c.charCodeAt(0) - '0'.charCodeAt(0);
        }
        throw 'illegal char :' + c;
    };
    return _this;
};
//---------------------------------------------------------------------
// qrAlphaNum
//---------------------------------------------------------------------
const qrAlphaNum = function (data) {
    const _mode = QRMode.MODE_ALPHA_NUM;
    const _data = data;
    const _this = {};
    _this.getMode = function () {
        return _mode;
    };
    _this.getLength = function () {
        return _data.length;
    };
    _this.write = function (buffer) {
        const s = _data;
        let i = 0;
        while (i + 1 < s.length) {
            buffer.put(getCode(s.charAt(i)) * 45 + getCode(s.charAt(i + 1)), 11);
            i += 2;
        }
        if (i < s.length) {
            buffer.put(getCode(s.charAt(i)), 6);
        }
    };
    const getCode = function (c) {
        if ('0' <= c && c <= '9') {
            return c.charCodeAt(0) - '0'.charCodeAt(0);
        }
        else if ('A' <= c && c <= 'Z') {
            return c.charCodeAt(0) - 'A'.charCodeAt(0) + 10;
        }
        else {
            switch (c) {
                case '\u0020':
                    return 36;
                case '$':
                    return 37;
                case '%':
                    return 38;
                case '*':
                    return 39;
                case '+':
                    return 40;
                case '-':
                    return 41;
                case '.':
                    return 42;
                case '/':
                    return 43;
                case ':':
                    return 44;
                default:
                    throw 'illegal char :' + c;
            }
        }
    };
    return _this;
};
//---------------------------------------------------------------------
// qr8BitByte
//---------------------------------------------------------------------
const qr8BitByte = function (data) {
    const _mode = QRMode.MODE_8BIT_BYTE;
    const _bytes = qrcode.stringToBytes(data);
    const _this = {};
    _this.getMode = function () {
        return _mode;
    };
    _this.getLength = function () {
        return _bytes.length;
    };
    _this.write = function (buffer) {
        for (let i = 0; i < _bytes.length; i += 1) {
            buffer.put(_bytes[i], 8);
        }
    };
    return _this;
};
//---------------------------------------------------------------------
// qrKanji
//---------------------------------------------------------------------
const qrKanji = function (data) {
    const _mode = QRMode.MODE_KANJI;
    const stringToBytes = qrcode.stringToBytes;
    void (function (c, code) {
        // self test for sjis support.
        const test = stringToBytes(c);
        if (test.length != 2 || ((test[0] << 8) | test[1]) != code) {
            throw 'sjis not supported.';
        }
    })('\u53cb', 0x9746);
    const _bytes = stringToBytes(data);
    const _this = {};
    _this.getMode = function () {
        return _mode;
    };
    _this.getLength = function () {
        return ~~(_bytes.length / 2);
    };
    _this.write = function (buffer) {
        const data = _bytes;
        let i = 0;
        while (i + 1 < data.length) {
            let c = ((0xff & data[i]) << 8) | (0xff & data[i + 1]);
            if (0x8140 <= c && c <= 0x9ffc) {
                c -= 0x8140;
            }
            else if (0xe040 <= c && c <= 0xebbf) {
                c -= 0xc140;
            }
            else {
                throw 'illegal char at ' + (i + 1) + '/' + c;
            }
            c = ((c >>> 8) & 0xff) * 0xc0 + (c & 0xff);
            buffer.put(c, 13);
            i += 2;
        }
        if (i < data.length) {
            throw 'illegal char at ' + (i + 1);
        }
    };
    return _this;
};
export default qrcode;
export const stringToBytes = qrcode.stringToBytes;
