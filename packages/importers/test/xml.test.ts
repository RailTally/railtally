import { describe, expect, it } from 'vitest';
import { decodeXmlAttr } from '../src/jmri-roster-write.ts';
import { decodeEntities, parseXml } from '../src/xml.ts';

// One decoder for the reader and the writers (TS-2).
describe('XML entity decoding', () => {
  it('decodes the five named entities and numeric references, once', () => {
    expect(decodeEntities('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;')).toBe(`A & B <C> "D" 'E'`);
    expect(decodeEntities('caf&#233; caf&#xE9; caf&#xe9;')).toBe('café café café');
    // Decoded in one pass: "&amp;lt;" is the text "&lt;", not "<".
    expect(decodeEntities('&amp;lt; &amp;#65;')).toBe('&lt; &#65;');
  });

  it("leaves names that aren't XML's own alone, built-in object names included", () => {
    expect(decodeEntities('A&constructor; B&toString; C&__proto__; D&nbsp;')).toBe(
      'A&constructor; B&toString; C&__proto__; D&nbsp;',
    );
  });

  it("reads a reference that isn't a real character as � instead of failing", () => {
    expect(decodeEntities('a&#x110000;b &#xD800; &#99999999999999999999;')).toBe('a�b � �');
    const root = parseXml('<roster><locomotive roadName="A&#x110000;&constructor;"/></roster>');
    expect(root.children[0]?.attrs.roadName).toBe('A�&constructor;');
  });

  it('is what the roster and Ops writers compare with', () => {
    expect(decodeXmlAttr('Caf&#233; &amp; Co &constructor;')).toBe('Café & Co &constructor;');
  });
});
