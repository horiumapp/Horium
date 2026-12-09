// PIX EMV-QRC generator
// Formatting as per Banco Central do Brasil specs

const normalizeAscii = (value: string) =>
    value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9 .\-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

export function generatePixPayload(
    pixKey: string,
    amount: number,
    merchantName: string = 'Horium App',
    merchantCity: string = 'Sao Paulo',
    txid: string = 'HORIUM'
) {
    const trimmedKey = (pixKey || '').trim();
    if (!trimmedKey || trimmedKey.length > 77) {
        throw new Error('Chave PIX inválida.');
    }
    if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error('Valor PIX inválido.');
    }

    const pad = (str: string, length: number = 2) => String(str).padStart(length, '0');
    const utf8Length = (str: string) => new TextEncoder().encode(str).length;

    const payloadFormatIndicator = '000201';

    const gui = 'br.gov.bcb.pix';
    const keyMsg = `01${pad(String(utf8Length(trimmedKey)))}${trimmedKey}`;
    const merchantAccountInfo = `26${pad(String(4 + utf8Length(gui) + utf8Length(keyMsg)))}0014${gui}${keyMsg}`;

    const merchantCategoryCode = '52040000';
    const transactionCurrency = '5303986';
    const amountStr = amount.toFixed(2);
    const transactionAmount = `54${pad(String(amountStr.length))}${amountStr}`;

    const countryCode = '5802BR';

    const cleanName = (normalizeAscii(merchantName).slice(0, 25) || 'Horium App');
    const merchantNameField = `59${pad(String(cleanName.length))}${cleanName}`;

    const cleanCity = (normalizeAscii(merchantCity).slice(0, 15) || 'Sao Paulo');
    const merchantCityField = `60${pad(String(cleanCity.length))}${cleanCity}`;

    const cleanTxid = (txid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || 'HORIUM';
    const txidMsg = `05${pad(String(cleanTxid.length))}${cleanTxid}`;
    const additionalDataField = `62${pad(String(txidMsg.length))}${txidMsg}`;

    const payload = [
        payloadFormatIndicator,
        merchantAccountInfo,
        merchantCategoryCode,
        transactionCurrency,
        transactionAmount,
        countryCode,
        merchantNameField,
        merchantCityField,
        additionalDataField,
        '6304'
    ].join('');

    const crc = crc16(payload).toString(16).toUpperCase().padStart(4, '0');
    return payload + crc;
}

function crc16(str: string): number {
    const bytes = new TextEncoder().encode(str);
    let crc = 0xFFFF;
    for (let i = 0; i < bytes.length; i++) {
        crc ^= bytes[i] << 8;
        for (let j = 0; j < 8; j++) {
            if ((crc & 0x8000) !== 0) {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
        crc &= 0xFFFF;
    }
    return crc;
}
