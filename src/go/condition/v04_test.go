package condition

import "testing"

func TestV05NestedOpponentTargets(t *testing.T) {
	event := []byte(`{"事件":"解释为何穿戴装备","syntax_version":"0.5"}`)
	const hero = `any(对局.玩家列表, .是否存活 and .排名 != 我方.排名 and any(.场上英雄列表, .名称 == "韩信" and .等级 >= 100))`
	const gear = `any(对局.玩家列表, .是否存活 and .排名 != 我方.排名 and any(.场上英雄列表, "远程" in .标签 and any(.装备列表, .名称 == "寒霜侵袭")))`
	tests := []struct {
		expression, players string
		want                bool
	}{
		{hero, `[{"排名":2,"是否存活":true,"场上英雄列表":[{"名称":"韩信","等级":100}]}]`, true},
		{hero, `[{"排名":2,"是否存活":true,"场上英雄列表":[{"名称":"韩信","等级":99},{"名称":"李信","等级":200}]}]`, false},
		{hero, `[{"排名":1,"是否存活":true,"场上英雄列表":[{"名称":"韩信","等级":100}]},{"排名":2,"是否存活":false,"场上英雄列表":[{"名称":"韩信","等级":100}]},{"排名":3,"是否存活":true}]`, false},
		{gear, `[{"排名":2,"是否存活":true,"场上英雄列表":[{"标签":["远程"],"装备列表":[{"名称":"寒霜侵袭"}]}]}]`, true},
		{gear, `[{"排名":2,"是否存活":true,"场上英雄列表":[{"标签":["远程"],"装备列表":[]},{"标签":["近战"],"装备列表":[{"名称":"寒霜侵袭"}]}]}]`, false},
	}
	for _, tc := range tests {
		state := []byte(`{"我方":{"排名":1},"对局":{"玩家列表":` + tc.players + `}}`)
		if got, err := EvaluateCondition(event, tc.expression, state); err != nil || got != tc.want {
			t.Errorf("%s: got %v, %v, expected %v", tc.players, got, err, tc.want)
		}
	}
}

func TestV05AcomiaCoreLevel(t *testing.T) {
	event := []byte(`{"事件":"解释为何转移装备","syntax_version":"0.5"}`)
	const own = "我方.阿科米亚核心等级"
	const opponent = "对手 != nil and 对手.阿科米亚核心等级"
	for _, test := range []struct {
		expression, state string
		want, invalid     bool
	}{
		{own + " >= 10", `{"我方":{"阿科米亚核心等级":12}}`, true, false},
		{opponent + " > " + own, `{"我方":{"阿科米亚核心等级":3},"对手":{"阿科米亚核心等级":7}}`, true, false},
		{own + " == 0", `{"我方":{}}`, true, false},
		{own + " == 0", `{"我方":{"阿科米亚核心等级":0}}`, true, false},
		{own + " == 0", `{"我方":{"阿科米亚核心等级":null}}`, true, false},
		{own + " == 0", `{}`, false, false},
		{opponent + " == 0", `{"对手":{}}`, true, false},
		{opponent + " == 0", `{"对手":null}`, false, false},
		{opponent + " == 0", `{}`, false, false},
		{own + " == " + own, `{"我方":{"阿科米亚核心等级":"0"}}`, false, false},
		{own + " == " + own, `{"我方":{"阿科米亚核心等级":false}}`, false, false},
		{own + " == " + own, `{"我方":{"阿科米亚核心等级":0.5}}`, false, false},
		{`any(对局.玩家列表, .阿科米亚核心等级 == 0)`, `{"对局":{"玩家列表":[{}]}}`, true, false},
		{`我方.等级 == 0`, `{"我方":{}}`, false, false},
		{`对手.阿科米亚核心等级 == 0`, `{"对手":{}}`, false, true},
		{own + ` == "0"`, `{"我方":{}}`, false, true},
	} {
		t.Run(test.expression+" "+test.state, func(t *testing.T) {
			got, err := EvaluateCondition(event, test.expression, []byte(test.state))
			if got != test.want || (err != nil) != test.invalid {
				t.Fatalf("got (%v, %v), expected (%v, invalid=%v)", got, err, test.want, test.invalid)
			}
		})
	}
}

func TestV05HeroPoolRemaining(t *testing.T) {
	const event = "解释为何从战场出售英雄"
	const path = "动作.英雄.卡池剩余数量"
	for _, test := range []struct {
		hero string
		want bool
	}{
		{`{"卡池剩余数量":0}`, true},
		{`{"卡池剩余数量":2}`, true},
		{`{"卡池剩余数量":3}`, false},
		{`{}`, true},
		{`{"卡池剩余数量":null}`, true},
		{`{"卡池剩余数量":"0"}`, false},
		{`{"卡池剩余数量":false}`, false},
		{`{"卡池剩余数量":0.5}`, false},
	} {
		t.Run(test.hero, func(t *testing.T) {
			state := []byte(`{"动作":{"英雄":` + test.hero + `},"我方":{"场上英雄列表":[` + test.hero + `]}}`)
			for _, expression := range []string{path + " <= 2", "any(我方.场上英雄列表, .卡池剩余数量 <= 2)"} {
				if got, err := EvaluateConditionV04(event, expression, state); err != nil || got != test.want {
					t.Errorf("%s: got (%v, %v), want %v", expression, got, err, test.want)
				}
			}
		})
	}
	if _, err := EvaluateConditionV04(event, path+` == "2"`, []byte("{}")); err == nil {
		t.Error("expected a string comparison to be rejected")
	}
	const selected = "动作.选中.卡池剩余数量 <= 2"
	if got, err := EvaluateConditionV04("解释为何购买效果牌", selected+` and 动作.选中.站位.列 == 0`, []byte(`{"动作":{"选中":{"卡牌类型":"效果牌"}}}`)); err != nil || !got {
		t.Errorf("mixed card inventory and position: got (%v, %v), want (true, nil)", got, err)
	}
}

func TestV05PoolRemainingByHeroName(t *testing.T) {
	const event = "解释为何穿戴装备"
	const lookup = `卡池剩余["初遇神明·梦奇"]`
	for _, test := range []struct {
		name, expression, state string
		want                    bool
	}{
		{"literal hero name", lookup + " <= 2", `{"卡池剩余":{"初遇神明·梦奇":2}}`, true},
		{"zero", lookup + " == 0", `{"卡池剩余":{"初遇神明·梦奇":0}}`, true},
		{"missing fixed key", lookup + " == 0", `{"卡池剩余":{}}`, true},
		{"fixed identifier", `卡池剩余.韩信 == 3`, `{"卡池剩余":{"韩信":3}}`, true},
		{"above threshold", lookup + " <= 2", `{"卡池剩余":{"初遇神明·梦奇":3}}`, false},
		{"action hero name", `卡池剩余[动作.目标英雄.名称] <= 2`, `{"动作":{"目标英雄":{"名称":"初遇神明·梦奇"}},"卡池剩余":{"初遇神明·梦奇":2}}`, true},
		{"missing dynamic name", `not (卡池剩余[动作.目标英雄.名称] == 0)`, `{"动作":{"目标英雄":{}},"卡池剩余":{"初遇神明·梦奇":2}}`, false},
		{"predicate hero name", `any(我方.场上英雄列表, 卡池剩余[.名称] <= 2)`, `{"我方":{"场上英雄列表":[{"名称":"初遇神明·梦奇"}]},"卡池剩余":{"初遇神明·梦奇":2}}`, true},
		{"action hero field", `动作.目标英雄.卡池剩余数量 <= 2`, `{"动作":{"目标英雄":{"卡池剩余数量":2}}}`, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got, err := EvaluateConditionV04(event, test.expression, []byte(test.state)); err != nil || got != test.want {
				t.Fatalf("got (%v, %v), want (%v, nil)", got, err, test.want)
			}
		})
	}
	for _, state := range []string{
		`{}`, `{"卡池剩余":null}`, `{"卡池剩余":[0]}`, `{"卡池剩余":{"韩信":0}}`,
		`{"卡池剩余":{"初遇神明·梦奇":null}}`, `{"卡池剩余":{"初遇神明·梦奇":true}}`,
		`{"卡池剩余":{"初遇神明·梦奇":"0"}}`, `{"卡池剩余":{"初遇神明·梦奇":0.0}}`,
	} {
		if got, err := EvaluateConditionV04(event, "not ("+lookup+" == 0)", []byte(state)); err != nil || got {
			t.Errorf("%s: got (%v, %v), want (false, nil)", state, got, err)
		}
	}
}

func TestV05PoolRemainingRejectsInvalidLookup(t *testing.T) {
	const event = "解释为何穿戴装备"
	for _, expression := range []string{
		`卡池剩余.韩信.名称 == 0`, `卡池剩余[0] == 0`, `卡池剩余[我方.等级] == 0`,
		`我方.场上英雄列表[0].等级 == 0`, `我方.场上英雄列表["韩信"] == 0`,
		`卡池剩余["韩信"] == "0"`,
	} {
		if _, err := EvaluateConditionV04(event, expression, []byte(`{}`)); err == nil {
			t.Errorf("expected rejection of %s", expression)
		}
	}
}

func TestV06LineupNamesAreOnlyAvailableOutsidePredicates(t *testing.T) {
	const event = "解释为何上阵英雄"
	const invalid = `any(对局.玩家列表, "小乔" in .阵容英雄名列表)`
	if _, err := EvaluateConditionV04(event, invalid, []byte(`{}`)); err == nil {
		t.Error("expected lineup names in an item predicate to be rejected")
	}
	const valid = `动作.英雄.名称 in 我方.阵容英雄名列表`
	state := []byte(`{"动作":{"英雄":{"名称":"小乔"}},"我方":{"阵容英雄名列表":["小乔"]}}`)
	if got, err := EvaluateConditionV04(event, valid, state); err != nil || !got {
		t.Errorf("got (%v, %v), want (true, nil)", got, err)
	}
}

func TestV05MatchStageBoundaries(t *testing.T) {
	event := []byte(`{"事件":"解释为何准备战斗","syntax_version":"0.5"}`)
	for _, test := range []struct{ round, stage string }{
		{"3", "前期"}, {"4", "中期"}, {"11", "中期"}, {"12", "后期"},
	} {
		state := []byte(`{"对局":{"当前回合数":` + test.round + `,"当前阶段":"战斗阶段"}}`)
		got, err := EvaluateCondition(event, `对局.比赛阶段 == "`+test.stage+`" and 对局.当前阶段 == "战斗阶段"`, state)
		if err != nil || !got {
			t.Fatalf("round %s: got (%v, %v)", test.round, got, err)
		}
	}
}

func TestV04HeroMergeResult(t *testing.T) {
	event := []byte(`{"事件":"解释为何合成英雄","syntax_version":"0.4"}`)
	expression := `动作.英雄.等级 < 40 and 动作.合成后等级 != nil and 动作.合成后等级 >= 40 and 动作.合成后已觉醒 != nil and not 动作.合成后已觉醒`
	for _, test := range []struct {
		state string
		want  bool
	}{
		{`{"动作":{"英雄":{"等级":39},"合成后等级":40,"合成后已觉醒":false}}`, true},
		{`{"动作":{"英雄":{"等级":39},"合成后等级":40}}`, false},
		{`{"动作":{"英雄":{"等级":40},"合成后等级":40,"合成后已觉醒":false}}`, false},
	} {
		got, err := EvaluateCondition(event, expression, []byte(test.state))
		if err != nil || got != test.want {
			t.Fatalf("%s: got (%v, %v), expected %v", test.state, got, err, test.want)
		}
	}
}

func TestV04HandSaleCandidate(t *testing.T) {
	event := []byte(`{"事件":"解释为何从手牌出售英雄","syntax_version":"0.4"}`)
	expression := `动作.英雄.名称 == "赵云" and not 动作.英雄.已觉醒 and any(我方.手牌列表, .名称 == "灵感爆发") and any(我方.手牌列表, .卡牌类型 == "英雄" and not .已觉醒 and .名称 == "甄姬")`
	for _, test := range []struct {
		state string
		want  bool
	}{
		{`{"动作":{"英雄":{"名称":"赵云","已觉醒":false}},"我方":{"手牌列表":[{"名称":"灵感爆发"},{"名称":"甄姬","卡牌类型":"英雄","已觉醒":false}]}}`, true},
		{`{"动作":{"英雄":{"名称":"赵云","已觉醒":false}},"我方":{"手牌列表":[{"名称":"灵感爆发"},{"名称":"甄姬","卡牌类型":"英雄","已觉醒":true}]}}`, false},
		{`{"动作":{"英雄":{"名称":"赵云","已觉醒":true}},"我方":{"手牌列表":[{"名称":"灵感爆发"},{"名称":"甄姬","卡牌类型":"英雄","已觉醒":false}]}}`, false},
	} {
		got, err := EvaluateCondition(event, expression, []byte(test.state))
		if err != nil || got != test.want {
			t.Fatalf("%s: got (%v, %v), expected %v", test.state, got, err, test.want)
		}
	}
}

func TestV04Condition(t *testing.T) {
	event := []byte(`{"事件":"解释为何转移装备","syntax_version":"0.4"}`)
	state := []byte(`{"对手":null,"我方":{"场上英雄列表":[{"名称":"花木兰","等级":10}]},"动作":{"目标英雄":{"名称":"花木兰"}}}`)
	for _, test := range []struct {
		expression    string
		want, invalid bool
	}{
		{`any(我方.场上英雄列表, .名称 == 动作.目标英雄.名称)`, true, false},
		{`sum(filter(我方.场上英雄列表, .等级 >= 10), .等级) == 10`, true, false},
		{`对手 == nil or (对手.主C != nil and 对手.主C.等级 > 40)`, true, false},
		{`对手 == nil or 对手.主C.等级 > 40`, false, true},
		{`对手 == nil or 动作.未声明 == 1`, false, true},
		{`动作.目标英雄 is "花木兰"`, false, true},
	} {
		t.Run(test.expression, func(t *testing.T) {
			got, err := EvaluateCondition(event, test.expression, state)
			if got != test.want || (err != nil) != test.invalid {
				t.Fatalf("got (%v, %v), expected (%v, invalid=%v)", got, err, test.want, test.invalid)
			}
		})
	}
}
