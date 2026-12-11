"""Approve all items in a dependency group through one canonical journal."""

from collections import defaultdict
from copy import deepcopy

import json_store
from edit_locks import EditLocks
from entry_changes import target
from knowledge_conflicts import is_blocked
from note_bundle import conflicts_with_alias, conflicts_with_note
from proposals import _now
from workspace import Conflict, store_lock


def _current_group(store, conn, item):
    ids = item.get('approval_group', {}).get('proposal_ids', [item['id']])
    rows = [store._get(conn, pid) for pid in ids]
    if any(row['status'] != 'pending' or row['author'] != item['author'] for row in rows):
        raise Conflict('联动提案已改变，请重新载入')
    return rows


def _status(store, conn, row, action, reviewer, revision=None):
    if row['status'] == 'pending':
        row.update(status={'approve': 'approved', 'reject': 'rejected', 'withdraw': 'withdrawn'}[action],
                   reviewed_by=reviewer, revision=row['revision']+1, updated_at=_now())
        if revision is not None:
            row['result_revision'] = revision
        store._put(conn, row)
    return row


def _new_record(store, row, index):
    record = deepcopy(row['_created_record'])
    meta = record['metadata']
    if conflicts_with_note(meta, index) or conflicts_with_alias(store.root, meta['id']):
        raise Conflict('已有相同身份或同赛季同名笔记：'+meta['title'])
    for claim in meta.get('claim_annotations', []):
        for evidence in claim.get('evidence', []):
            json_store.validate_entry_evidence(store.root, evidence,
                                               allow_missing=row['_context'].get('allow_missing_sources', False))
    json_store.validate_semantics(store.root, record, require_claim_refs=True)
    index.append(meta)
    return record


def _changed_record(store, conn, note_id, rows, revoked):
    original = store._note(note_id)
    evidence = []
    for row in rows:
        if store._conflict(row, original):
            raise Conflict('正文或插入锚点已变化，请重新合并：'+note_id)
        if 'evidence_changes' in row:
            evidence.append((row['node_id'], row['_base_claims'], row['evidence_changes']))
        evidence.extend((entry['node']['id'], [], entry['evidence_changes'])
                        for entry in row.get('section_entries', []) if entry['evidence_changes'])
    if locks := getattr(store, 'edit_locks', None):
        revoked.extend(locks.revoke_annotators(conn, note_id, [target(row) for row in rows]))
    staged = original
    # Apply insertions from the right first, then delete any anchors used by
    # their dependencies. The canonical comparison above uses the original.
    for row in sorted(rows, key=lambda row: (row['kind'] != 'insert', -row['order'])):
        staged = {**staged, 'body': store._apply_body(conn, row, staged)}
    return json_store.edit(store.root, note_id,
        {'revision':original['metadata']['revision'], 'document':staged['body']},
        _entry_evidence=evidence or None, _locked=True, _prepare=True,
        _allow_missing_sources=any(row['_context'].get('allow_missing_sources') for row in rows))


def review(store, conn, item, actor, action):
    rows = _current_group(store, conn, item)
    reviewer = actor['username']
    if action != 'approve':
        return next(row for row in [_status(store,conn,row,action,reviewer) for row in rows] if row['id']==item['id'])
    grouped = defaultdict(list)
    for row in rows:
        grouped[row['note_id']].append(row)
    revoked = []
    with store_lock(store.root, wait=True):
        json_store.recover(store.root)
        index = list(json_store.reader_index(store.root))
        records = []
        for note_id, proposals in grouped.items():
            if is_blocked(store.root, note_id):
                raise Conflict('笔记存在待裁决的同步冲突：'+note_id)
            if proposals[0]['kind'] == 'create':
                records.append(_new_record(store, proposals[0], index))
            else:
                records.append(_changed_record(store, conn, note_id, proposals, revoked))
        prepared = json_store.save(store.root, records, origin='manual', partial=True, prepare_only=True)
        revisions = {row['id']:row['revision'] for row in prepared['index']['notes'] if row['id'] in grouped}
        receipt = {'workspace': str(store.root.resolve()), 'reviewed_by': reviewer,
                   'bundle_expected': revisions, 'bundle_proposals': [row['id'] for row in rows],
                   'revoked_leases': revoked}
        store._write_receipt(receipt)
        json_store.write_file(store.root / json_store.JOURNAL, prepared)
        json_store.recover(store.root)
    return next(row for row in [_status(store,conn,row,action,reviewer,revisions[row['note_id']])
                                 for row in rows] if row['id']==item['id'])


def recover(store, conn, receipt):
    with store_lock(store.root, wait=True):
        json_store.recover(store.root)
        revisions = {row['id']:row['revision'] for row in json_store.reader_index(store.root)}
    expected = receipt['bundle_expected']
    if not all(revisions.get(nid)==revision for nid,revision in expected.items()):
        return
    EditLocks.recover_receipt(conn, receipt)
    for pid in receipt['bundle_proposals']:
        row = store._get(conn,pid)
        _status(store,conn,row,'approve',receipt['reviewed_by'],expected[row['note_id']])
