from collections import Counter


def edited_text_list(before, values, exclude=''):
    """Keep exact retained occurrences; normalize only newly submitted text."""
    remaining = Counter(before)
    seen = set(before).intersection(values)
    result = []
    for value in values:
        if remaining[value]:
            remaining[value] -= 1
            result.append(value)
        else:
            text = value.strip()
            if text and text != exclude and text not in seen:
                result.append(text)
                seen.add(text)
    return result
