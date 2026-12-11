"""Strict portable speech template schema. This module performs no I/O."""
from copy import deepcopy
from collections import Counter
import json
import math
import re
import template_rules as rules
from template_v04 import KEYED_SYNTAX_VERSIONS

ID = re.compile(r'[A-Za-z0-9_-]{1,128}\Z')
KEY = re.compile(r'[a-z][a-z0-9_]{0,63}\Z')
CATEGORIES = {'players','heroes','equipment','talents','derivatives','effect-cards','player-skills'}
WORKFLOW_METADATA = {'review_status','last_modified_by','reviewed_by','reviewed_at','entity_snapshot'}
REVIEW_STATUSES = {'needs_revision','ai_generated','initial_reviewed','final_reviewed'}
GROUP_METADATA = {'version', 'mode', 'tags', 'batch', 'explanation', 'explanation_before',
                  'explanation_source', 'explanation_after', 'wording_brief', 'instruction', 'condition_description'} | WORKFLOW_METADATA


GROUP_SEASONS = ('S1', 'S2')


def _group_range(group, key, label, normalize, choices=None):
    if key not in group:
        return ()
    value = group[key]
    if isinstance(value, str) and len(value) <= 80 and value == value.strip():
        return (normalize(value),) if value else ()
    if isinstance(value, list) and value and all(
            isinstance(item, str) and 0 < len(item) <= 80 and item == item.strip() for item in value):
        items = {normalize(item) for item in value}
        if len(items) == len(value) and (choices is None or items.issubset(choices)):
            return tuple(sorted(items))
    raise ValueError(label + '须为不超过 80 字的文本或由有效且不重复的文本组成的非空列表')


def project_range(group,key):
    """Return only usable members of an existing range for read-only projections."""
    value=group.get(key)
    if not isinstance(value,list):return value
    normalize=str.upper if key=='version' else str
    seen=set()
    result=[]
    for member in value:
        if not isinstance(member,str) or not member.strip() or member.strip()!=member or len(member)>80:continue
        normalized=normalize(member)
        if normalized in seen or key=='version' and normalized not in GROUP_SEASONS:continue
        seen.add(normalized)
        result.append(member)
    return result


def validate_range_change(previous,group,key):
    validator=group_versions if key=='version' else group_modes
    old=(previous or {}).get(key)
    if isinstance(old,str) and old:old=[old]
    value=group.get(key)
    if not isinstance(old,list) or not isinstance(value,list) or not value:
        validator(group)
        return
    added=list(additions(old,value))
    if added:
        validator({key:added})
        normalize=str.upper if key=='version' else str
        counts=Counter(normalize(item) for item in value if isinstance(item,str))
        if any(counts[normalize(item)]>1 for item in added):
            raise ValueError('范围成员重复：'+key)


def group_versions(group):
    return _group_range(group, 'version', '版本', str.upper, GROUP_SEASONS) or ('S1',)


def group_seasons(group):
    versions = group_versions(group)
    return versions if versions[0] in GROUP_SEASONS else ('S1',)


def group_modes(group):
    return _group_range(group, 'mode', '模式', str)


def group_applies(group, season, mode=None):
    return season in group_seasons(group) and (mode is None or mode in group_modes(group))


def fields(value, allowed, required=()):
    if not isinstance(value, dict) or set(value)-set(allowed) or set(required)-set(value):
        raise ValueError('模板字段无效或包含不允许的隐藏字段')


def identity(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError('模板身份必须为 1–128 位英文字母、数字、下划线或连字符')
    return value


def text(value, label='名称'):
    if not isinstance(value, str) or not value.strip() or len(value)>100000:
        raise ValueError(label+'不能为空或过长')
    return value


def number(value):
    return type(value) is int or isinstance(value,float) and math.isfinite(value)


def unique(items, label):
    if not isinstance(items,list):raise ValueError(label+'必须为列表')
    seen=set()
    for item in items:
        if not isinstance(item,dict):raise ValueError(label+'格式无效')
        uid=identity(item.get('id'))
        if uid in seen:raise ValueError(label+'身份重复：'+uid)
        seen.add(uid)


def entity_ref(value, entities, categories=None):
    fields(value,{'id','name'},{'id','name'})
    text(value.get('id'),'实体身份');text(value.get('name'),'实体名称')
    entity=entities.get(value['id'])
    if entity is None:raise ValueError('未知实体：'+value['id'])
    if categories and entity.get('category') not in categories:raise ValueError('实体类别不匹配：'+value['id'])


def typed(value, parameter, entities):
    kind=parameter['type']
    valid=(kind=='text' and isinstance(value,str) or kind=='number' and number(value)
           or kind=='boolean' and isinstance(value,bool) or kind=='entity' and isinstance(value,dict))
    if not valid:raise ValueError('参数值类型不匹配：'+parameter['key'])
    if kind=='entity':entity_ref(value,entities,parameter.get('entity_categories'))


_MISSING = object()


def same_value(left, right):
    # Python considers 1 and True equal, but JSON schema fields distinguish them.
    return left is right or (left == right and json.dumps(left, sort_keys=True) == json.dumps(right, sort_keys=True))


def changed_fields(previous, current):
    if previous is None:
        return set(current)
    return {key for key in previous.keys() | current.keys()
            if not same_value(previous.get(key, _MISSING), current.get(key, _MISSING))}


def by_id(rows):
    return {row['id']: row for row in rows}


def additions(previous, current):
    """Retain multiplicity when a value-based list has no persistent item IDs."""
    counts = Counter(json.dumps(item, sort_keys=True) for item in previous)
    for item in current:
        key = json.dumps(item, sort_keys=True)
        if counts[key]:
            counts[key] -= 1
        else:
            yield item


def validate_event(event, entities, *, retired_suggestions=None, previous=None):
    fields(event,{'id','name','category','parameters'},{'id','name','parameters'})
    changed = changed_fields(previous, event)
    identity(event['id'])
    if 'name' in changed:text(event['name'])
    if 'category' in changed:text(event.get('category','未分类'),'事件分类')
    if 'name' in changed and event['name'].endswith('（旧版）'):
        raise ValueError('该旧版事件已停用：'+event['name'])
    if 'parameters' not in changed:return
    unique(event['parameters'],'参数')
    previous_params = by_id((previous or {}).get('parameters', []))
    keys = Counter(p['key'] for p in event['parameters'] if isinstance(p.get('key'),str))
    for p in event['parameters']:
        fields(p,{'id','key','name','type','dsl_type','entity_categories','suggestions','min','max'},{'id','key','name','type'})
        old = previous_params.get(p['id'])
        modified = changed_fields(old,p)
        if 'dsl_type' in modified and 'dsl_type' in p:rules.check_type(p['dsl_type'],rules.catalog())
        if 'key' in modified and (not isinstance(p['key'],str) or not KEY.fullmatch(p['key']) or keys[p['key']] > 1):raise ValueError('参数英文键无效或重复')
        if 'key' in modified and p['key'] in {'and','or','not','true','false','in','is','has'}:raise ValueError('条件关键词不能作为事件参数：'+p['key'])
        if 'name' in modified:text(p['name'],'参数名称')
        if 'type' in modified and p['type'] not in ('text','number','boolean','entity'):raise ValueError('未知参数类型')
        if modified & {'type','entity_categories'} and 'entity_categories' in p:
            cats=p['entity_categories']
            if p['type']!='entity' or not isinstance(cats,list) or not cats:raise ValueError('实体参数类别无效')
            prior=(old or {}).get('entity_categories',[]) if 'type' not in modified else []
            if any(not isinstance(c,str) or c not in CATEGORIES or cats.count(c)>1 for c in additions(prior,cats)):
                raise ValueError('实体参数类别无效')
        if modified & {'type','min','max'} and any(k in p for k in ('min','max')):
            if p['type']!='number' or any(not number(p[k]) for k in ('min','max') if k in p):raise ValueError('数字范围建议无效')
            if 'min' in p and 'max' in p and p['min']>p['max']:raise ValueError('数字范围建议顺序无效')
        if modified & {'suggestions','type','entity_categories'} and 'suggestions' in p:
            if not isinstance(p['suggestions'],list):raise ValueError('参数建议必须为列表')
            scoped={**(retired_suggestions or {}).get(p['id'],{}),**entities}
            prior = (old or {}).get('suggestions', [])
            if previous is None or modified & {'type','entity_categories'}:
                for value in p['suggestions']:typed(value,p,scoped)
            if previous is not None:
                for value in additions(prior,p['suggestions']):typed(value,p,entities)


def validate_group(group, events, entities, notes, *, previous_scope=None, previous=None,
                   previous_event=None, retired=None, editable_catalog=False, recheck_lineup=False):
    fields(group,{'id','name','ignored','event_id','scope','conditions','utterances','related_entities'} | GROUP_METADATA | rules.RULE_FIELDS,
           {'id','name','event_id','scope','conditions','utterances'})
    changed = changed_fields(previous,group)
    old = previous or {}
    identity(group['id'])
    if 'name' in changed:text(group['name'])
    if 'ignored' in changed and 'ignored' in group and type(group['ignored']) is not bool:
        raise ValueError('模板组忽略状态必须是布尔值')
    if 'explanation' in changed and 'explanation' in group:
        explanation = group['explanation']
        if not isinstance(explanation, str) or len(explanation) > 300:
            raise ValueError('模板组说明必须为不超过 300 个字符的文本')
    for key in ('version','mode'):
        if key in changed:validate_range_change(previous,group,key)
    for key, label in (('tags','标签'), ('batch','批次')):
        if key in changed and key in group:
            values = group[key]
            prior = old.get(key, [])
            if (not isinstance(values, list) or any(not isinstance(value, str) or not 0 < len(value) <= 40
                                                    or value != value.strip() for value in additions(prior,values))
                    or any(values.count(value)>1 for value in additions(prior,values))):
                raise ValueError(label+'须为互不重复的 1 至 40 字文本')
    if 'review_status' in changed and group.get('review_status') is not None and (not isinstance(group['review_status'],str) or group['review_status'] not in REVIEW_STATUSES):
        raise ValueError('模板组审核状态无效')
    if 'last_modified_by' in changed and 'last_modified_by' in group:
        modifier=group['last_modified_by']
        fields(modifier,{'kind','username'},{'kind'})
        if modifier['kind'] not in ('ai','user'):raise ValueError('模板组最后修改人无效')
        if modifier['kind']=='user':text(modifier.get('username'),'最后修改人')
        elif 'username' in modifier:raise ValueError('AI 修改人不应包含账号')
    for key in ('reviewed_by','reviewed_at'):
        if key in changed and key in group:text(group[key],'复核记录')
    if 'entity_snapshot' in changed and 'entity_snapshot' in group:
        snapshot=group['entity_snapshot']
        fields(snapshot,{'season','version','entities'},{'season','entities'})
        text(snapshot['season'],'官方资料赛季')
        if 'version' in snapshot:text(snapshot['version'],'官方资料版本')
        if (not isinstance(snapshot['entities'],dict) or any(not isinstance(row,dict) for row in snapshot['entities'].values())):
            raise ValueError('模板组官方描述快照无效')
    for key in ('explanation_before', 'explanation_source', 'explanation_after', 'condition_description'):
        if key in changed and key in group and (not isinstance(group[key], str) or len(group[key]) > 100000):
            raise ValueError('说明与依据分项格式无效或过长')
    if 'wording_brief' in changed and 'wording_brief' in group and not isinstance(group['wording_brief'], str):
        raise ValueError('话术构思须为文本')
    if 'instruction' in changed and 'instruction' in group:
        text(group['instruction'], '生成指令')
    event=events.get(group['event_id']) if isinstance(group['event_id'],str) else None
    event_changed = previous is None or 'event_id' in changed or (event is None and previous_event is not None)
    if event is None and event_changed:raise ValueError('话术组引用的事件不存在')
    event = event or {'name':'','parameters':[]}
    params={p['key']:p for p in event['parameters']}
    old_params={p['key']:p for p in (previous_event or event)['parameters']}
    parameter_changes = {key for key in params.keys() | old_params.keys()
                         if changed_fields(old_params.get(key),params.get(key,{})) & {'key','type','dsl_type','entity_categories'}}
    if editable_catalog:
        event=rules.editable_event(event)
        params={p['key']:p for p in event['parameters']}
        if previous_event is not None:previous_event=rules.editable_event(previous_event)
    keyed = group.get('syntax_version') in KEYED_SYNTAX_VERSIONS
    keyed_event_changed = keyed and previous_event and previous_event['name'] != event['name']
    from src.python.condition import utterance_references
    expression = group.get('expression','')
    rule_changed = event_changed or keyed_event_changed or bool(changed & (rules.RULE_FIELDS - {'priority','publication_hold'}))
    if not keyed and parameter_changes and isinstance(expression,str):
        from src.python.condition import _tokens, ConditionError
        try:
            prior_token = None
            for token, value, _ in _tokens(expression):
                if token == 'id' and prior_token != '.' and value in parameter_changes:
                    rule_changed = True
                    break
                prior_token = token
        except ConditionError:
            pass  # No further dependency can be read past the invalid token.
    if rule_changed or keyed and 'conditions' in changed:
        # Utterances have independent IDs and are checked below.
        rules.validate_rule({**group,'utterances':[]},event,
                            check_priority=previous is None or 'priority' in changed,
                            check_hold=previous is None or 'publication_hold' in changed)
    else:
        if 'priority' in changed and 'priority' in group:
            if type(group['priority']) is not int or not isinstance(group.get('expression'),str):
                raise ValueError('条件文本或优先级无效')
        if 'publication_hold' in changed and 'publication_hold' in group:
            rules.validate_rule({'publication_hold':group['publication_hold']},event)
    scope=group['scope'];fields(scope,{'player_id','lineup_note_id','lineup_name'},{'player_id','lineup_note_id'})
    player,lineup=scope['player_id'],scope['lineup_note_id']
    scope_changes = changed_fields(old.get('scope'),scope)
    if 'lineup_name' in scope and scope_changes & {'lineup_name','lineup_note_id'}:
        text(scope['lineup_name'],'适用阵容名称')
        if lineup is not None:raise ValueError('适用阵容名称和阵容笔记不能同时设置')
    if player is not None and 'player_id' in scope_changes:
        if not isinstance(player,str) or player not in entities or entities[player].get('category')!='players':raise ValueError('适用棋手不存在')
    if lineup is not None and (recheck_lineup or scope_changes & {'lineup_note_id','player_id'}):
        note=notes.get(lineup) if isinstance(lineup,str) else None
        if note is None or note.get('type')!='lineup':
            if recheck_lineup or not isinstance(lineup,str) or scope!=previous_scope:raise ValueError('适用阵容笔记不存在')
        elif player is None or note.get('player_id')!=player:raise ValueError('阵容笔记与适用棋手不一致')
    unique(group['conditions'],'条件')
    old_conditions = by_id(old.get('conditions',[]))
    validated_conditions = []
    for c in group['conditions']:
        fields(c,{'id','parameter_key','operator','value'},{'id','parameter_key','operator','value'})
        previous_condition = old_conditions.get(c['id'])
        if not event_changed and same_value(c,previous_condition) and c['parameter_key'] not in parameter_changes:continue
        validated_conditions.append(c)
        p=params.get(c['parameter_key']) if isinstance(c['parameter_key'],str) else None
        if p is None:raise ValueError('条件引用了未知参数')
        op=c['operator']
        if op in ('eq','ne'):
            same_ref = (previous_condition or {}).get('value')
            same_anchor = isinstance(same_ref,dict) and isinstance(c['value'],dict) and same_ref.get('id')==c['value'].get('id')
            typed(c['value'],p,{**(retired or {}),**entities} if same_anchor else entities)
        elif p['type']=='number' and op in ('gt','gte','lt','lte','between'):
            value=c['value']
            if op=='between':
                if not isinstance(value,list) or len(value)!=2 or not all(number(v) for v in value) or value[0]>value[1]:raise ValueError('数字区间必须为有序的两个数字')
            elif not number(value):raise ValueError('数字比较需要数字值')
        else:raise ValueError('参数不支持该比较方式')
    unique(group['utterances'],'话术')
    if (previous is None or changed & {'utterances','syntax_version','conditions_error','instruction'}) and not group['utterances'] and not (group.get('syntax_version') in KEYED_SYNTAX_VERSIONS and
                                       (group.get('conditions_error') or group.get('instruction'))):
        raise ValueError('每组至少需要一条话术')
    references = {}
    old_utterances = by_id(old.get('utterances',[]))
    for u in group['utterances']:
        fields(u,{'id','text','ignored','fixed'},{'id','text'})
        modified = changed_fields(old_utterances.get(u['id']),u)
        check_text = event_changed or keyed_event_changed or 'syntax_version' in changed or 'text' in modified
        if check_text:
            text(u['text'],'话术')
            if keyed:
                from src.python.condition.v04 import compile_template
                compile_template(event['name'],u['text'])
        if not keyed and (check_text or parameter_changes or changed & {'expression','conditions_error'}):
            try:paths = utterance_references(u['text'])
            except ValueError:
                if check_text:raise
                # This unchanged, unparseable text had no usable slot binding.
                paths = ()
            if check_text:
                references.update(dict.fromkeys(paths))
            else:
                for path in paths:
                    if path.split('.')[0] in parameter_changes:
                        references[path] = None
                    elif path not in params and changed & {'expression','conditions_error'}:
                        # A changed expression may revoke a binding that made this path valid.
                        try:previously_bound = path in _bindings_for([path],old,previous_event or event)
                        except ValueError:previously_bound = False
                        if old.get('conditions_error') or previously_bound:
                            references[path] = None
        if 'ignored' in modified and 'ignored' in u and type(u['ignored']) is not bool:
            raise ValueError('话术忽略状态必须是布尔值')
        if 'fixed' in modified and 'fixed' in u and type(u['fixed']) is not bool:
            raise ValueError('话术固定状态必须是布尔值')
    if references.keys() - params.keys() and not group.get('conditions_error'):
        allowed = set(params) | _bindings_for(references,group,event)
        unknown = [path for path in references if path not in allowed]
        if unknown:
            raise ValueError('话术引用需要已声明参数、单实体路径、必选的 in 字面量条件或数值比较：'+'、'.join(unknown))
    refs=group.get('related_entities',[])
    if not isinstance(refs,list):raise ValueError('关联实体必须为列表')
    old_refs = {ref['id']:ref for ref in old.get('related_entities',[])}
    old_counts=Counter(ref['id'] for ref in old.get('related_entities',[]))
    seen=Counter()
    for ref in refs:
        prior = old_refs.get(ref.get('id')) if isinstance(ref,dict) else None
        if not same_value(ref,prior):
            entity_ref(ref,{**(retired or {}),**entities} if prior else entities)
        seen[ref['id']]+=1
        if seen[ref['id']]>max(old_counts[ref['id']],1):raise ValueError('关联实体重复')
    if 'expression' not in group and validated_conditions:
        rules.validate_rule(rules.editor_rule({'conditions':validated_conditions},event,{**(retired or {}),**entities}),event)


def _bindings_for(paths,group,event):
    from src.python.condition import entity_utterance_references, literal_in_bindings, numeric_utterance_bindings
    catalog = rules.library_catalog([event])
    allowed = entity_utterance_references(paths,event['name'],catalog)
    if group.get('expression'):
        allowed.update(literal_in_bindings(group['expression'],event['name'],catalog))
        allowed.update(numeric_utterance_bindings(group['expression'],event['name'],catalog))
    return allowed


def validate_library(document, entities=None, notes=None, *, retired_entities=None, retired_suggestions=None, previous_scopes=None):
    """Validate canonical arrays, returning a detached normalized public document."""
    fields(document,{'kind','schema_version','events','groups'},{'schema_version','events','groups'})
    if document.get('kind','speech-template-library')!='speech-template-library' or type(document['schema_version']) is not int or document['schema_version']!=1:raise ValueError('模板库格式或版本无效')
    unique(document['events'],'事件');unique(document['groups'],'话术组')
    entities=entities or {};notes=notes or {}
    for event in document['events']:validate_event(event,entities,retired_suggestions=(retired_suggestions or {}).get(event['id']))
    if len({e['name'] for e in document['events']})!=len(document['events']):
        raise ValueError('事件名称重复，请为事件使用唯一名称')
    events={e['id']:e for e in document['events']}
    for group in document['groups']:
        # Retired references are scoped to an existing canonical record. Never
        # insert these into the global catalog used by new groups or imports.
        scoped={**(retired_entities or {}).get(group['id'],{}),**entities}
        validate_group(group,events,scoped,notes,previous_scope=(previous_scopes or {}).get(group['id']))
    result=deepcopy(document)
    for e in result['events']:e.setdefault('category','未分类')
    result['events']=order_events(result['events'])
    for g in result['groups']:g.setdefault('related_entities',[])
    return result


# Legacy groups could reference a virtual built-in without an event file.
RETIRED_BUILTIN_IDS = {
    'battle_prepare','effect_buy','effect_select','equipment_equip','equipment_transfer',
    'hero_buy','hero_deploy','hero_merge','hero_sell_hand','player_level','shop_lock',
    'shop_refresh','skill_select','skill_use','talent_select','effect_use','equipment_merge',
}


def builtin_events():
    return rules.workbook_events() + [rules.explanation_event(event) for event in legacy_events()] + [
        {'id': 'match_start', 'name': '比赛开始', 'category': rules.REMINDER_CATEGORY, 'parameters': []},
    ]


def legacy_events():
    definitions=[
        ('hero_sell_board','从场上出售英雄','英雄','hero','heroes'),
        ('hero_select','选择英雄牌','英雄','hero','heroes'),
        ('unit_move','移动单位','战场','unit','heroes'),
        ('lineup_ready','阵容成型','关键局势',None,None),('health_crisis','血量危机','关键局势',None,None),
        ('player_streak','玩家连胜','关键局势',None,None),('opponent_streak','对手连胜','关键局势',None,None),
        ('dangerous_opponent','高危对手','关键局势',None,None),('opponent_equipment','对手关键装备','关键局势','equipment','equipment'),
        ('key_card_acquired','获得关键卡牌','关键局势','card',None),('key_card_shop','商店刷出关键卡牌','关键局势','card',None),
        ('auction_start','拍卖开始','拍卖开始',None,None)]
    result=[]
    names={'hero':'英雄','effect':'效果牌','equipment':'装备','unit':'单位','card':'关键卡牌'}
    for eid,name,category,key,entity_category in definitions:
        params=[{'id':'p_situation','key':'situation','name':'场上情况','type':'text'},
                {'id':'p_stage','key':'stage','name':'对局阶段','type':'text','suggestions':['前期','中期','后期']}]
        if key:
            p={'id':'p_'+key,'key':key,'name':names[key],'type':'entity'}
            if entity_category:p['entity_categories']=[entity_category]
            params.append(p)
        if eid in ('health_crisis','dangerous_opponent'):
            params.append({'id':'p_health','key':'health','name':'血量','type':'number','min':0})
        if eid in ('player_streak','opponent_streak'):
            params.append({'id':'p_streak','key':'streak','name':'连胜数','type':'number','min':0})
        result.append({'id':eid,'name':name,'category':category,'parameters':params})
    return result


def order_events(events):
    ranks={event['id']:i for i,event in enumerate(builtin_events())}
    return sorted(events,key=lambda event:(ranks.get(event['id'],len(ranks)),event['id']))
