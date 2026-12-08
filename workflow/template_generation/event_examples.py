"""Load and validate the workflow's own event-specific editorial examples."""
import argparse
import json
from pathlib import Path
import re

from src.python.condition.v04 import compile_template

from .editorial import check_auction_wording, phrase_length


HERE = Path(__file__).resolve().parent
RESOURCE = HERE / 'references/event-examples.json'
REQUIRED = {'condition', 'utterance'}
SOURCE_FIELDS = {'file', 'group_id', 'utterance_id'}
ENERGY = re.compile(r'[0-9零〇一二两三四五六七八九十百]+\s*(?:点)?\s*能量')
BUDGET = re.compile(r'预算|出价|建议|不超过|上限|能量内')


def load():
    return json.loads(RESOURCE.read_text(encoding='utf-8'))


def for_prompt(rows):
    groups = {label: [] for label in ('完整人工定稿', '仅可借鉴部分的人工定稿', '历史案例')}
    for row in rows:
        if 'borrow_only' in row:
            label = '仅可借鉴部分的人工定稿'
        elif 'source' in row:
            label = '完整人工定稿'
        else:
            label = '历史案例'
        groups[label].append({key: value for key, value in row.items() if key != 'source'})
    return {label: rows for label, rows in groups.items() if rows}


def validate_row(row, event):
    if (not isinstance(row, dict) or not REQUIRED <= row.keys()
            or row.keys() - REQUIRED - {'source', 'borrow_only'}
            or any(not isinstance(row[key], str) or not row[key].strip() for key in REQUIRED)):
        raise ValueError(f'{event} 的样例须包含非空的条件和话术，可附人工来源及借鉴范围')
    if 'source' in row:
        source = row['source']
        if (not isinstance(source, dict) or source.keys() != SOURCE_FIELDS
                or any(not isinstance(value, str) or not value.strip() for value in source.values())):
            raise ValueError(f'{event} 的人工来源须包含文件名、组 ID 和话术 ID')
    if 'borrow_only' in row:
        if ('source' not in row or not isinstance(row['borrow_only'], str)
                or not row['borrow_only'].strip()):
            raise ValueError(f'{event} 的借鉴范围须为非空文本，并附人工来源')
        return

    check_auction_wording(event, row['utterance'])
    if '拍卖' in event and not any(ENERGY.search(part) and BUDGET.search(part)
                                 for part in re.split(r'[。！？；，]', row['utterance'])):
        raise ValueError(f'{event} 的样例话术须明确写出拍卖预算')
    if 'source' in row and phrase_length(compile_template(event, row['utterance'], authoring=True)) > 30:
        raise ValueError(f'{event} 的完整人工样例须不超过 30 字，槽位各计 4 字')


def validate(examples, definitions):
    if not isinstance(examples, dict):
        raise ValueError('样例库须按正式事件组织')
    for event, rows in examples.items():
        if event not in definitions or not isinstance(rows, list):
            raise ValueError(f'样例库的事件未登记或样例不是数组：{event}')
        for row in rows:
            validate_row(row, event)


def main(argv=None):
    parser = argparse.ArgumentParser(description='检查工作流人工话术样例。')
    parser.add_argument('--check', action='store_true', help='校验样例库格式、事件和条件')
    parser.parse_args(argv)
    try:
        definitions = json.loads((HERE / 'references/events.json').read_text(encoding='utf-8'))
        examples = load()
        validate(examples, definitions)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')
    print(f'{sum(map(len, examples.values()))} 条样例，覆盖 {sum(map(bool, examples.values()))}/{len(definitions)} 个正式事件。')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
