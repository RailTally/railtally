import { describe, expect, it } from 'vitest';
import { SETUP_PAGE } from '../src/setup-page.ts';

const script = () => SETUP_PAGE.split('<script>')[1]?.split('</script>')[0] ?? '';

describe('setup page', () => {
  it('has a script that parses', () => {
    // Backslashes in the page's template literal are easy to get wrong (a "\/" in a regex once
    // broke the whole script, leaving setup stuck on "Loading…"). Parsing doesn't run it.
    expect(script()).toContain('fetch(');
    expect(() => new Function(script())).not.toThrow();
  });

  it('takes its words from the message file', () => {
    expect(SETUP_PAGE).toContain('<h1>Set up RailTally</h1>');
    expect(SETUP_PAGE).toContain('value="My Collection"');
    expect(script()).toContain('"pickRegion":"Pick at least one region you model."');
    expect(SETUP_PAGE).not.toContain('${');
  });

  it('offers the community catalog unticked, with sending greyed out until lookups are ticked', () => {
    expect(SETUP_PAGE).toContain('<input type="checkbox" name="catalogLookup" value="1">');
    expect(SETUP_PAGE).toContain('<input type="checkbox" name="catalogSubmit" value="1" disabled>');
    expect(SETUP_PAGE).toContain('Let members send products to the community catalog');
  });
});
