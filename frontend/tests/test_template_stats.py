from pathlib import Path
from types import SimpleNamespace
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'frontend'), str(ROOT / '.codex/skills/wanxiangqi-knowledge/scripts')]
import template_stats
import templates_http


class StatisticsTest(unittest.TestCase):
    def test_board_is_independent_after_first_read(self):
        with tempfile.TemporaryDirectory() as folder:
            server = SimpleNamespace(root=Path(folder))
            actor = {'role': 'admin'}
            path = '/api/templates/statistics'
            def load():
                return templates_http.get(server, actor, path, path)
            def write(**change):
                return templates_http.mutate(server, actor, path, 'POST', change)
            with patch('lineup_catalog.LineupCatalog') as catalog, patch.object(
                    template_stats, 'seed', side_effect=[
                        [{'name':'甲','heroes':['小乔']}], [{'name':'乙','heroes':['曹操']}]
                    ]) as seed:
                self.assertEqual(load()[0]['heroes'], ['小乔'])
                self.assertEqual(write(action='add', name='乙')[1]['heroes'], ['曹操'])
                write(action='save', name='甲', heroes=[])
                write(action='save', name='乙', heroes=['大乔','大乔'])
                self.assertEqual(load(), [{'name':'甲','heroes':[]},{'name':'乙','heroes':['大乔']}])
                self.assertEqual(seed.call_count, 2)
                catalog.return_value.roster.assert_called_once()
                with self.assertRaises(PermissionError):
                    templates_http.mutate(server, {'role':'viewer'}, path, 'POST', {'action':'add','name':'丙'})

    def test_hero_ids_and_counter_picks(self):
        record = {'body':{'nodes':[
            {'type':'heading','title':'对策英雄'},
            {'type':'entry','key':'大乔','value':'临时选用'},
        ]}}
        with patch.object(template_stats.reader_store, 'projection', return_value={
                'summary':{'lineup_heroes':['card:1','小乔','大乔']}}):
            self.assertEqual(template_stats.note_heroes(record, {'card:1':'小乔'}), ['小乔'])
