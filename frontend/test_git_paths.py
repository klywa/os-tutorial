from pathlib import Path
import tempfile,subprocess,unittest,sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from git_paths import commit_selected


class NoteRenameSyncTests(unittest.TestCase):
    def test_case_only_note_rename_stages_both_paths_with_ignorecase_enabled(self):
        from test_knowledge_git import git, store
        from website_sync import SyncManager, allowed_path

        folder = Path(__file__).resolve().parents[1] / 'raw/test-temp'
        folder.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder) as temporary:
            root = Path(temporary)
            git(root, 'init', '-b', 'master')
            git(root, 'config', 'user.name', 'Rename Test')
            git(root, 'config', 'user.email', 'rename@example.invalid')
            git(root, 'config', 'core.ignorecase', 'true')
            (root / '.gitignore').write_text('raw/\n', encoding='utf-8')
            before = store.create(root, dict(type='other', title='笔记ABC', request_id='rename-case'))
            git(root, 'add', '.')
            git(root, 'commit', '-m', 'baseline')

            saved = store.edit(root, before['id'], {'revision': before['revision'], 'title': '笔记abc'})
            self.assertEqual(saved['title'], '笔记abc')
            self.assertRegex(saved['path'], r'^knowledge/other/笔记abc-S1-[0-9a-f]{8}\.json$')
            manager = SyncManager(root, root / 'raw/state')
            paths = [path for path in manager._changed() if allowed_path(path)]
            commit_selected(root, paths, 'publish renamed note', lambda *args: git(root, *args))
            files = git(root, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only',
                        'HEAD', 'knowledge/other').splitlines()
            self.assertEqual(set(files), {saved['path'], store.meta_path(saved['path'])})

class SelectedPathsTests(unittest.TestCase):
 def test_large_selection_is_literal_and_keeps_unrelated_staged_content(self):
  folder=Path(__file__).resolve().parents[1]/'raw/reports/knowledge-sync-20261103/test-temp';folder.mkdir(parents=True,exist_ok=True)
  with tempfile.TemporaryDirectory(dir=folder) as temporary:
   root=Path(temporary)
   def git(*args):
    result=subprocess.run(['git','-C',str(root),*args],capture_output=True,text=True,encoding='utf-8')
    if result.returncode:raise RuntimeError(result.stderr)
    return result.stdout.strip()
   git('init','-b','master');git('config','user.name','Test');git('config','user.email','test@example.invalid')
   (root/'.gitignore').write_text('raw/\n');(root/'private.txt').write_text('before')
   git('add','.');git('commit','-m','initial')
   (root/'private.txt').write_text('unrelated staged change');git('add','private.txt')
   paths=['history/'+str(i)+'[中文]'+('x'*70)+'.json' for i in range(600)]
   (root/'history').mkdir()
   for path in paths:(root/path).write_text('{}')
   commit_selected(root,paths,'selected only',git)
   self.assertEqual(git('show','HEAD:private.txt'),'before')
   self.assertEqual(git('diff','--cached','--name-only'),'private.txt')
   self.assertEqual(len(git('ls-tree','-r','--name-only','HEAD','history').splitlines()),600)
