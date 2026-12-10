import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CardSeasonTabs,cardPreviewSources} from './EntityCards';
import {cardSnapshotPath} from './cardCatalog';
import type {CardSummary} from './types';

it('requests snapshots using the card’s season regardless of the page season',()=>{
 expect(cardSnapshotPath('S1','card:5113','versions')).toBe('cards/card%3A5113/versions?season=S1&snapshot=1');
 expect(cardSnapshotPath('S2','card:1015113')).toBe('cards/card%3A1015113?season=S2&snapshot=1');
});

it('shows the active season and keeps unavailable seasons out of the tab order',()=>{
 const both=renderToStaticMarkup(<CardSeasonTabs available={['S1','S2']} active="S2" id="card" select={()=>{}}/>);
 expect(both).toMatch(/aria-selected="false"[^>]*tabindex="-1"[^>]*>S1/);
 expect(both).toMatch(/aria-selected="true"[^>]*tabindex="0"[^>]*>S2/);
 const single=renderToStaticMarkup(<CardSeasonTabs available={['S2']} active="S2" id="card" select={()=>{}}/>);
 expect(single).toContain('S2');
 expect(single).not.toContain('role="tab"');
});

it('does not treat a same-named fallback from another category as a season version',()=>{
 const s1={id:'card:641016',name:'贤者的庇护',category:'equipment'} as CardSummary;
 const s2={id:'card:646018',name:'贤者的庇护',category:'talents'} as CardSummary;
 const cardSeasons=new Map([[s1,'S1'],[s2,'S2']] as const);
 expect(cardPreviewSources([{card:s1},{card:s2}],{cards:[s1,s2],season:'S1',cardSeasons}))
  .toEqual([{card:s1,season:'S1'}]);
 expect(cardPreviewSources([{card:s2}],{cards:[s1,s2],season:'S1',cardSeasons}))
  .toEqual([{card:s2,season:'S2'}]);
});
