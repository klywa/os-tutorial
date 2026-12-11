"""Identify the stored items and reference values an edit affects."""


def rows_by_key(rows, key='id'):
    return {row[key]: row for row in rows if isinstance(row, dict) and isinstance(row.get(key), str)}


def affected_references(values, previous=(), *, removed=()):
    return (value for value in values if value not in previous or value in removed)
