import { describe, expect, it } from 'vitest';
import {
  detectAll,
  detectCard,
  detectFin,
  detectIban,
  detectPhone,
  detectSecrecy,
  detectVoen,
  voenChecksumValid,
  ibanMod97,
  luhn,
  normalizeText,
  summarize,
} from './detectors';

const rulesOf = (text: string) => summarize(detectAll(text)).rules;

describe('IBAN (MOD 97-10)', () => {
  it('accepts the registry example AZ IBAN, compact and grouped', () => {
    expect(ibanMod97('AZ21NABZ00000000137010001944')).toBe(true);
    expect(detectIban('AZ21NABZ00000000137010001944')).toHaveLength(1);
    expect(detectIban('Hesab: AZ21 NABZ 0000 0000 1370 1000 1944.')).toHaveLength(1);
    expect(detectIban('lower case az21nabz00000000137010001944 too')).toHaveLength(1);
  });
  it('rejects wrong check digits, wrong country, wrong shape and truncation', () => {
    expect(ibanMod97('AZ22NABZ00000000137010001944')).toBe(false);
    expect(detectIban('AZ22NABZ00000000137010001944')).toHaveLength(0);
    expect(detectIban('AZ21NABZ0000000013701000194')).toHaveLength(0); // 27 chars
    expect(detectIban('AZ21NABZ000000001370100019445')).toHaveLength(0); // 29 chars glued
    expect(detectIban('AZ211ABZ00000000137010001944')).toHaveLength(0); // bank code must be letters
    expect(detectIban('DE89370400440532013000')).toHaveLength(0); // valid German IBAN, not AZ
  });
});

describe('payment cards (Luhn)', () => {
  it('accepts valid test PANs with spaces, dashes or none', () => {
    expect(luhn('4111111111111111')).toBe(true);
    expect(detectCard('Kart: 4111 1111 1111 1111')).toHaveLength(1);
    expect(detectCard('5555-5555-5555-4444')).toHaveLength(1);
    expect(detectCard('amex 378282246310005')).toHaveLength(1);
  });
  it('rejects Luhn failures, trivial runs and out-of-range lengths', () => {
    expect(luhn('4111111111111112')).toBe(false);
    expect(detectCard('4111 1111 1111 1112')).toHaveLength(0);
    expect(detectCard('0000 0000 0000 0000')).toHaveLength(0);
    expect(detectCard('411111111111')).toHaveLength(0); // 12 digits
    expect(detectCard('41111111111111111111')).toHaveLength(0); // 20 digits
  });
  it('does not find a card inside the digits of a grouped IBAN', () => {
    expect(detectCard('AZ21 NABZ 0000 0000 1370 1000 1944')).toHaveLength(0);
  });
});

describe('FİN', () => {
  it('needs a context word and accepts dotted capital İ', () => {
    expect(detectFin('FİN: 5ZK8L2M')).toHaveLength(1);
    expect(detectFin('fin kodu 5ZK8L2M')).toHaveLength(1);
    expect(detectFin('Şəxsiyyət vəsiqəsi, 5ZK8L2M')).toHaveLength(1);
    expect(detectFin('Model 5ZK8L2M, sifariş tamamlandı')).toHaveLength(0);
  });
  it('excludes the letters I and O and all-letter words', () => {
    expect(detectFin('FIN 5OK8L2M')).toHaveLength(0);
    expect(detectFin('FIN 5IK8L2M')).toHaveLength(0);
    expect(detectFin('FIN ABSOLUT')).toHaveLength(0);
  });
});

describe('VÖEN', () => {
  it('computes the check digit like python-stdnum', () => {
    expect(voenChecksumValid('1401555071')).toBe(true);
    expect(voenChecksumValid('1401555081')).toBe(false);
    expect(voenChecksumValid('1400057421')).toBe(true);
  });
  it('accepts real published VÖENs (banks and the customs committee)', () => {
    for (const n of ['9900006111', '9900001881', '1301703781', '1300049571']) {
      expect(voenChecksumValid(n)).toBe(true);
      expect(detectVoen(`Hesab sahibi ${n}`)).toHaveLength(1); // found even without the word VÖEN
    }
  });
  it('reports any 10 digits ending in 1 or 2 near VÖEN/VOEN/TIN', () => {
    expect(detectVoen('VÖEN: 1400057421')).toEqual([{ rule: 'AZ_VOEN', index: 6, confidence: 'high' }]);
    expect(detectVoen('TIN 1400057422')).toHaveLength(1);
    expect(detectVoen('VOEN 1400057423')).toHaveLength(0); // ends in 3
    expect(detectVoen('VÖEN 1234567891')[0]?.confidence).toBe('normal'); // bad check digit, still reported
  });
  it('accepts the 9-digit form with the leading zero dropped', () => {
    expect(detectVoen('VÖEN 401555071')).toHaveLength(1);
  });
  it('without a context word, reports only numbers whose check digit holds', () => {
    expect(detectVoen('Müqavilə tərəfi 1401555071')).toHaveLength(1);
    expect(detectVoen('Sifariş nömrəsi 1401555081')).toHaveLength(0);
    expect(detectVoen('Zəng: 0501555071')).toHaveLength(0); // leading 0 reads as a phone number
  });
});

describe('AZ phone', () => {
  it('matches +994, 994 and 0 prefixes', () => {
    expect(detectPhone('+994 50 123 45 67')).toHaveLength(1);
    expect(detectPhone('994501234567')).toHaveLength(1);
    expect(detectPhone('050-123-45-67')).toHaveLength(1);
    expect(detectPhone('(050) 123 45 67')).toHaveLength(1);
    expect(detectPhone('0 (50) 123 45 67')).toHaveLength(1);
    expect(detectPhone('012 555 12 34')).toHaveLength(1);
  });
  it('ignores unknown operator codes and longer digit runs', () => {
    expect(detectPhone('+994 33 123 45 67')).toHaveLength(0);
    expect(detectPhone('1050123456789')).toHaveLength(0);
  });
});

describe('secrecy markings', () => {
  it('is case-insensitive and Unicode-aware', () => {
    expect(detectSecrecy('MƏXFİ')).toHaveLength(1);
    expect(detectSecrecy('Bu sənəd məxfidir')).toHaveLength(1);
    expect(detectSecrecy('TAM MƏXFİ')).toHaveLength(1); // counted once, not as "tam məxfi" + "məxfi"
    expect(detectSecrecy('Xüsusi əhəmiyyətli')).toHaveLength(1);
    expect(detectSecrecy('XİDMƏTİ İSTİFADƏ ÜÇÜN')).toHaveLength(1);
    expect(detectSecrecy('Konfidensial')).toHaveLength(1);
    expect(detectSecrecy('Strictly Confidential')).toHaveLength(1);
    expect(detectSecrecy('КОНФИДЕНЦИАЛЬНО')).toHaveLength(1);
    expect(detectSecrecy('Совершенно секретно')).toHaveLength(1);
  });
  it('does not flag "məxfilik" (privacy) or "confidentiality"', () => {
    expect(detectSecrecy('Məxfilik siyasəti')).toHaveLength(0);
    expect(detectSecrecy('Confidentiality agreement')).toHaveLength(0);
  });
});

describe('Azerbaijani document sample', () => {
  const sample = [
    'Hörmətli həmkarlar,',
    'MƏXFİ — yalnız daxili istifadə üçün.',
    'Əməkdaşın FİN kodu: 5ZK8L2M, işəgötürənin VÖEN: 1400057421.',
    'Ödəniş üçün hesab: AZ21 NABZ 0000 0000 1370 1000 1944.',
    'Əlaqə: +994 50 123 45 67.',
  ].join('\n');

  it('flags every rule present and nothing else', () => {
    expect(rulesOf(sample)).toEqual(['AZ_FIN', 'AZ_VOEN', 'AZ_IBAN', 'AZ_PHONE', 'SECRECY_MARKING']);
  });

  it('returns ids and counts only — never the matched text', () => {
    const s = summarize(detectAll(sample));
    expect(Object.keys(s).sort()).toEqual(['counts', 'rules']);
    const json = JSON.stringify(s);
    for (const secret of ['5ZK8L2M', '1400057421', 'NABZ', '123 45 67']) expect(json).not.toContain(secret);
    expect(s.counts.AZ_IBAN).toBe(1);
  });

  it('finds nothing in an ordinary note', () => {
    expect(rulesOf('Məxfilik siyasəti haqqında məlumat. Görüş sabah saat 10-da, otaq 204.')).toEqual([]);
  });

  it('is not fooled by zero-width characters or non-breaking spaces', () => {
    expect(rulesOf('AZ21 NABZ 0000 0000 1370 1000 1944')).toEqual(['AZ_IBAN']);
    expect(rulesOf('4111​1111​1111​1111')).toEqual(['PAYMENT_CARD']);
  });

  it('normalises to NFC (decomposed ə + combining marks)', () => {
    expect(normalizeText('Ü')).toBe('Ü');
    expect(rulesOf('XÜSUSİ əhəmiyyətli')).toEqual(['SECRECY_MARKING']);
  });
});
