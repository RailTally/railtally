import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readJmriRosterZip, readXlsx, SpreadsheetError, unzipLimited, ZipTooLargeError } from '../src/index.ts';

// 20 MB of zeros squeezes into a few KB: the shape of a "zip bomb".
const bomb = (name: string) => zipSync({ [name]: new Uint8Array(20 * 1024 * 1024) }, { level: 9 });

describe('unzipLimited', () => {
  it('unpacks within the limits', () => {
    const files = unzipLimited(zipSync({ 'a.txt': new TextEncoder().encode('hello') }), { maxTotalBytes: 1024 });
    expect(new TextDecoder().decode(files['a.txt'])).toBe('hello');
  });

  it('refuses a file that expands past the limit, before expanding it', () => {
    const zip = bomb('big.bin');
    expect(zip.length).toBeLessThan(200_000);
    expect(() => unzipLimited(zip, { maxTotalBytes: 1024 * 1024 })).toThrow(ZipTooLargeError);
  });

  it('counts only the files it keeps, and limits how many', () => {
    const zip = zipSync({ 'skip.bin': new Uint8Array(4096), 'a.xml': new Uint8Array(10), 'b.xml': new Uint8Array(10) });
    const kept = unzipLimited(zip, { maxTotalBytes: 100, keep: (n) => n.endsWith('.xml') });
    expect(Object.keys(kept).sort()).toEqual(['a.xml', 'b.xml']);
    expect(() => unzipLimited(zip, { maxTotalBytes: 1e6, maxFiles: 2 })).toThrow(ZipTooLargeError);
  });

  it('spreadsheets and JMRI zips use it', () => {
    // Under the 200 MB workbook limit: unreadable rather than refused, which is fine.
    expect(() => readXlsx(bomb('xl/workbook.xml'))).toThrow(SpreadsheetError);
    const huge = zipSync({ 'roster.xml': new Uint8Array(210 * 1024 * 1024) }, { level: 9 });
    expect(() => readXlsx(huge)).toThrow(/too large/);
    expect(() => readJmriRosterZip(huge)).toThrow(/too large/);
  }, 30_000); // compresses a 210 MB buffer: about 2.5 s alone, slower while the full suite runs
});
