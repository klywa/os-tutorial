import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from deploy import export_internal


class InternalExportTests(unittest.TestCase):
    def test_ignores_local_libraries_without_ignoring_distributed_cards(self):
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory)
            path = stage / '.gitignore'
            path.write_text('/raw/\n', encoding='utf-8')
            export_internal.ignore_local_libraries(stage)
            export_internal.ignore_local_libraries(stage)
            self.assertEqual(path.read_text(encoding='utf-8').splitlines(),
                             ['/raw/', '/knowledge/', '/templates/'])

    def test_copies_cards_and_code_but_starts_with_empty_libraries(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, stage = root / 'source', root / 'stage'
            stored = {
                'knowledge/index.meta.json': {'notes': [{'path': 'knowledge/lineups/old.json'}]},
                'knowledge/lineups/old.json': {'private_note': 'old'},
                'knowledge/lineups/old.meta.json': {'private_note': 'old'},
                'knowledge/cards/retained.json': {'card': 'keep'},
                'templates/events/old.json': {'id': 'old'},
                'templates/groups/old.json': {'id': 'old'},
                'templates/library.meta.json': {'private_template': 'old'},
                'website-data/cards.json': [{'id': 'card:1'}],
                'website-data/catalog.json': [{'name': 'old lineup'}],
                'website-data/usage-matches.json': {'assignments': {'old': {'note_id': 'old'}}},
                'workflow/template_generation/knowledge/lineups.json': [{'id': 'old lineup'}],
                'workflow/template_generation/knowledge/S1.json': [{'id': 'card:1'}],
                'frontend/example.json': {'code': 'keep'},
            }
            for relative, value in stored.items():
                path = source / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                export_internal.write(path, value)
            tracked = ('\0'.join(stored) + '\0').encode()
            with patch.object(export_internal, 'ROOT', source), patch.object(export_internal, 'git', return_value=tracked), patch.object(export_internal, 'ignored', return_value=set()):
                export_internal.copy_sources(stage, export_internal.read(export_internal.EDITION / 'paths.json'))
            for relative in ('knowledge/lineups/old.json', 'knowledge/lineups/old.meta.json',
                             'templates/events/old.json', 'templates/groups/old.json'):
                self.assertFalse((stage / relative).exists(), relative)
            self.assertEqual(export_internal.read(stage / export_internal.INDEX)['notes'], [])
            self.assertEqual(export_internal.read(stage / export_internal.INDEX)['aliases'], {})
            self.assertEqual(export_internal.read(stage / 'website-data/catalog.json'), [])
            self.assertEqual(export_internal.read(stage / 'website-data/usage-matches.json')['assignments'], {})
            lineup_seed = 'workflow/template_generation/knowledge/lineups.json'
            self.assertEqual(export_internal.read(stage / lineup_seed), [])
            self.assertEqual(export_internal.read(source / lineup_seed), stored[lineup_seed])
            for relative in ('knowledge/cards/retained.json', 'website-data/cards.json',
                             'workflow/template_generation/knowledge/S1.json', 'frontend/example.json'):
                self.assertEqual((stage / relative).read_bytes(), (source / relative).read_bytes())
            self.assertTrue((source / 'knowledge/lineups/old.json').exists())
