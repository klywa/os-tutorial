from collections import Counter
import json


def edited_text_list(before, values, exclude='', label='文本'):
    """Keep exact retained occurrences; normalize only newly submitted text."""
    if not isinstance(values, list):
        raise ValueError(label+'须为文字列表')
    before = before if isinstance(before, list) else []
    remaining = Counter(v for v in before if isinstance(v, str))
    # Some historical JSON lists have non-text entries. Match their exact JSON type and value.
    malformed = Counter(json.dumps(v, sort_keys=True) for v in before if not isinstance(v, str))
    seen = remaining.keys() & {v for v in values if isinstance(v, str)}
    result = []
    for value in values:
        if not isinstance(value, str):
            key = json.dumps(value, sort_keys=True)
            if not malformed[key]:
                raise ValueError(label+'须为文字列表')
            malformed[key] -= 1
            result.append(value)
        elif remaining[value]:
            remaining[value] -= 1
            result.append(value)
        else:
            text = value.strip()
            if text and text != exclude and text not in seen:
                result.append(text)
                seen.add(text)
    return result
