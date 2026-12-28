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
import { QRMath, qrPolynomial, QRRSBlock } from './qr-blocks.js';
//---------------------------------------------------------------------
// QRMode
//---------------------------------------------------------------------
export const QRMode = {
    MODE_NUMBER: 1 << 0,
    MODE_ALPHA_NUM: 1 << 1,
    MODE_8BIT_BYTE: 1 << 2,
    MODE_KANJI: 1 << 3,
};
//---------------------------------------------------------------------
// QRMaskPattern
//---------------------------------------------------------------------
const QRMaskPattern = {
    PATTERN000: 0,
    PATTERN001: 1,
    PATTERN010: 2,
    PATTERN011: 3,
    PATTERN100: 4,
    PATTERN101: 5,
    PATTERN110: 6,
    PATTERN111: 7,
};
//---------------------------------------------------------------------
// QRUtil
//---------------------------------------------------------------------
const PATTERN_POSITION_TABLE = [
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70],
    [6, 26, 50, 74],
    [6, 30, 54, 78],
    [6, 30, 56, 82],
    [6, 30, 58, 86],
    [6, 34, 62, 90],
    [6, 28, 50, 72, 94],
    [6, 26, 50, 74, 98],
    [6, 30, 54, 78, 102],
    [6, 28, 54, 80, 106],
    [6, 32, 58, 84, 110],
    [6, 30, 58, 86, 114],
    [6, 34, 62, 90, 118],
    [6, 26, 50, 74, 98, 122],
    [6, 30, 54, 78, 102, 126],
    [6, 26, 52, 78, 104, 130],
    [6, 30, 56, 82, 108, 134],
    [6, 34, 60, 86, 112, 138],
    [6, 30, 58, 86, 114, 142],
    [6, 34, 62, 90, 118, 146],
    [6, 30, 54, 78, 102, 126, 150],
    [6, 24, 50, 76, 102, 128, 154],
    [6, 28, 54, 80, 106, 132, 158],
    [6, 32, 58, 84, 110, 136, 162],
    [6, 26, 54, 82, 110, 138, 166],
    [6, 30, 58, 86, 114, 142, 170],
];
const G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0);
const G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0);
const G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);
export const QRUtil = {};
const getBCHDigit = function (data) {
    let digit = 0;
    while (data != 0) {
        digit += 1;
        data >>>= 1;
    }
    return digit;
};
QRUtil.getBCHTypeInfo = function (data) {
    let d = data << 10;
    while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
        d ^= G15 << (getBCHDigit(d) - getBCHDigit(G15));
    }
    return ((data << 10) | d) ^ G15_MASK;
};
QRUtil.getBCHTypeNumber = function (data) {
    let d = data << 12;
    while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
        d ^= G18 << (getBCHDigit(d) - getBCHDigit(G18));
    }
    return (data << 12) | d;
};
QRUtil.getPatternPosition = function (typeNumber) {
    return PATTERN_POSITION_TABLE[typeNumber - 1];
};
QRUtil.getMaskFunction = function (maskPattern) {
    switch (maskPattern) {
        case QRMaskPattern.PATTERN000:
            return function (i, j) {
                return (i + j) % 2 == 0;
            };
        case QRMaskPattern.PATTERN001:
            return function (i, _j) {
                return i % 2 == 0;
            };
        case QRMaskPattern.PATTERN010:
            return function (_i, j) {
                return j % 3 == 0;
            };
        case QRMaskPattern.PATTERN011:
            return function (i, j) {
                return (i + j) % 3 == 0;
            };
        case QRMaskPattern.PATTERN100:
            return function (i, j) {
                return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 == 0;
            };
        case QRMaskPattern.PATTERN101:
            return function (i, j) {
                return ((i * j) % 2) + ((i * j) % 3) == 0;
            };
        case QRMaskPattern.PATTERN110:
            return function (i, j) {
                return (((i * j) % 2) + ((i * j) % 3)) % 2 == 0;
            };
        case QRMaskPattern.PATTERN111:
            return function (i, j) {
                return (((i * j) % 3) + ((i + j) % 2)) % 2 == 0;
            };
        default:
            throw 'bad maskPattern:' + maskPattern;
    }
};
QRUtil.getErrorCorrectPolynomial = function (errorCorrectLength) {
    let a = qrPolynomial([1], 0);
    for (let i = 0; i < errorCorrectLength; i += 1) {
        a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0));
    }
    return a;
};
QRUtil.getLengthInBits = function (mode, type) {
    if (1 <= type && type < 10) {
        // 1 - 9
        switch (mode) {
            case QRMode.MODE_NUMBER:
                return 10;
            case QRMode.MODE_ALPHA_NUM:
                return 9;
            case QRMode.MODE_8BIT_BYTE:
                return 8;
            case QRMode.MODE_KANJI:
                return 8;
            default:
                throw 'mode:' + mode;
        }
    }
    else if (type < 27) {
        // 10 - 26
        switch (mode) {
            case QRMode.MODE_NUMBER:
                return 12;
            case QRMode.MODE_ALPHA_NUM:
                return 11;
            case QRMode.MODE_8BIT_BYTE:
                return 16;
            case QRMode.MODE_KANJI:
                return 10;
            default:
                throw 'mode:' + mode;
        }
    }
    else if (type < 41) {
        // 27 - 40
        switch (mode) {
            case QRMode.MODE_NUMBER:
                return 14;
            case QRMode.MODE_ALPHA_NUM:
                return 13;
            case QRMode.MODE_8BIT_BYTE:
                return 16;
            case QRMode.MODE_KANJI:
                return 12;
            default:
                throw 'mode:' + mode;
        }
    }
    else {
        throw 'type:' + type;
    }
};
QRUtil.getLostPoint = function (qrcode) {
    const moduleCount = qrcode.getModuleCount();
    let lostPoint = 0;
    // LEVEL1
    for (let row = 0; row < moduleCount; row += 1) {
        for (let col = 0; col < moduleCount; col += 1) {
            let sameCount = 0;
            const dark = qrcode.isDark(row, col);
            for (let r = -1; r <= 1; r += 1) {
                if (row + r < 0 || moduleCount <= row + r) {
                    continue;
                }
                for (let c = -1; c <= 1; c += 1) {
                    if (col + c < 0 || moduleCount <= col + c) {
                        continue;
                    }
                    if (r == 0 && c == 0) {
                        continue;
                    }
                    if (dark == qrcode.isDark(row + r, col + c)) {
                        sameCount += 1;
                    }
                }
            }
            if (sameCount > 5) {
                lostPoint += 3 + sameCount - 5;
            }
        }
    }
    // LEVEL2
    for (let row = 0; row < moduleCount - 1; row += 1) {
        for (let col = 0; col < moduleCount - 1; col += 1) {
            let count = 0;
            if (qrcode.isDark(row, col))
                count += 1;
            if (qrcode.isDark(row + 1, col))
                count += 1;
            if (qrcode.isDark(row, col + 1))
                count += 1;
            if (qrcode.isDark(row + 1, col + 1))
                count += 1;
            if (count == 0 || count == 4) {
                lostPoint += 3;
            }
        }
    }
    // LEVEL3
    for (let row = 0; row < moduleCount; row += 1) {
        for (let col = 0; col < moduleCount - 6; col += 1) {
            if (qrcode.isDark(row, col) &&
                !qrcode.isDark(row, col + 1) &&
                qrcode.isDark(row, col + 2) &&
                qrcode.isDark(row, col + 3) &&
                qrcode.isDark(row, col + 4) &&
                !qrcode.isDark(row, col + 5) &&
                qrcode.isDark(row, col + 6)) {
                lostPoint += 40;
            }
        }
    }
    for (let col = 0; col < moduleCount; col += 1) {
        for (let row = 0; row < moduleCount - 6; row += 1) {
            if (qrcode.isDark(row, col) &&
                !qrcode.isDark(row + 1, col) &&
                qrcode.isDark(row + 2, col) &&
                qrcode.isDark(row + 3, col) &&
                qrcode.isDark(row + 4, col) &&
                !qrcode.isDark(row + 5, col) &&
                qrcode.isDark(row + 6, col)) {
                lostPoint += 40;
            }
        }
    }
    // LEVEL4
    let darkCount = 0;
    for (let col = 0; col < moduleCount; col += 1) {
        for (let row = 0; row < moduleCount; row += 1) {
            if (qrcode.isDark(row, col)) {
                darkCount += 1;
            }
        }
    }
    const ratio = Math.abs((100 * darkCount) / moduleCount / moduleCount - 50) / 5;
    lostPoint += ratio * 10;
    return lostPoint;
};
//---------------------------------------------------------------------
// qrBitBuffer
//---------------------------------------------------------------------
export const qrBitBuffer = function () {
    const _buffer = [];
    let _length = 0;
    const _this = {};
    _this.getBuffer = function () {
        return _buffer;
    };
    _this.getAt = function (index) {
        const bufIndex = Math.floor(index / 8);
        return ((_buffer[bufIndex] >>> (7 - (index % 8))) & 1) == 1;
    };
    _this.put = function (num, length) {
        for (let i = 0; i < length; i += 1) {
            _this.putBit(((num >>> (length - i - 1)) & 1) == 1);
        }
    };
    _this.getLengthInBits = function () {
        return _length;
    };
    _this.putBit = function (bit) {
        const bufIndex = Math.floor(_length / 8);
        if (_buffer.length <= bufIndex) {
            _buffer.push(0);
        }
        if (bit) {
            _buffer[bufIndex] |= 0x80 >>> (_length % 8);
        }
        _length += 1;
    };
    return _this;
};
//---------------------------------------------------------------------
// qrNumber
//---------------------------------------------------------------------
const PAD0 = 0xec;
const PAD1 = 0x11;
const createBytes = function (buffer, rsBlocks) {
    let offset = 0;
    let maxDcCount = 0;
    let maxEcCount = 0;
    const dcdata = new Array(rsBlocks.length);
    const ecdata = new Array(rsBlocks.length);
    for (let r = 0; r < rsBlocks.length; r += 1) {
        const dcCount = rsBlocks[r].dataCount;
        const ecCount = rsBlocks[r].totalCount - dcCount;
        maxDcCount = Math.max(maxDcCount, dcCount);
        maxEcCount = Math.max(maxEcCount, ecCount);
        dcdata[r] = new Array(dcCount);
        for (let i = 0; i < dcdata[r].length; i += 1) {
            dcdata[r][i] = 0xff & buffer.getBuffer()[i + offset];
        }
        offset += dcCount;
        const rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
        const rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);
        const modPoly = rawPoly.mod(rsPoly);
        ecdata[r] = new Array(rsPoly.getLength() - 1);
        for (let i = 0; i < ecdata[r].length; i += 1) {
            const modIndex = i + modPoly.getLength() - ecdata[r].length;
            ecdata[r][i] = modIndex >= 0 ? modPoly.getAt(modIndex) : 0;
        }
    }
    let totalCodeCount = 0;
    for (let i = 0; i < rsBlocks.length; i += 1) {
        totalCodeCount += rsBlocks[i].totalCount;
    }
    const data = new Array(totalCodeCount);
    let index = 0;
    for (let i = 0; i < maxDcCount; i += 1) {
        for (let r = 0; r < rsBlocks.length; r += 1) {
            if (i < dcdata[r].length) {
                data[index] = dcdata[r][i];
                index += 1;
            }
        }
    }
    for (let i = 0; i < maxEcCount; i += 1) {
        for (let r = 0; r < rsBlocks.length; r += 1) {
            if (i < ecdata[r].length) {
                data[index] = ecdata[r][i];
                index += 1;
            }
        }
    }
    return data;
};
export const createData = function (typeNumber, errorCorrectionLevel, dataList) {
    const rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectionLevel);
    const buffer = qrBitBuffer();
    for (let i = 0; i < dataList.length; i += 1) {
        const data = dataList[i];
        buffer.put(data.getMode(), 4);
        buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber));
        data.write(buffer);
    }
    // calc num max data.
    let totalDataCount = 0;
    for (let i = 0; i < rsBlocks.length; i += 1) {
        totalDataCount += rsBlocks[i].dataCount;
    }
    if (buffer.getLengthInBits() > totalDataCount * 8) {
        throw 'code length overflow. (' + buffer.getLengthInBits() + '>' + totalDataCount * 8 + ')';
    }
    // end code
    if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
        buffer.put(0, 4);
    }
    // padding
    while (buffer.getLengthInBits() % 8 != 0) {
        buffer.putBit(false);
    }
    // padding
    while (true) {
        if (buffer.getLengthInBits() >= totalDataCount * 8) {
            break;
        }
        buffer.put(PAD0, 8);
        if (buffer.getLengthInBits() >= totalDataCount * 8) {
            break;
        }
        buffer.put(PAD1, 8);
    }
    return createBytes(buffer, rsBlocks);
};
