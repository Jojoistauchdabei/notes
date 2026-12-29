'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FL = require('../js/learn.js');

describe('lernen/fach-und-topics', () => {
  it('hat vier Fächer', () => {
    assert.equal(FL.SUBJECTS.length, 4);
    const ids = FL.SUBJECTS.map((s) => s.id);
    for (const want of ['physik', 'mathe', 'chemie', 'informatik']) {
      assert.ok(ids.indexOf(want) >= 0, 'fehlendes Fach: ' + want);
    }
  });
  it('jeweils mindestens ein Thema pro Fach', () => {
    FL.SUBJECTS.forEach((s) => {
      assert.ok(Array.isArray(s.topics) && s.topics.length >= 1, s.id + ' hat keine Themen');
      s.topics.forEach((t) => assert.ok(t.id && t.title && Array.isArray(t.resources) && t.questions, s.id + '/' + t.id));
    });
  });
  it('resourcesFor ist durchsuchbar', () => {
    const res = FL.resourcesFor('newtonsches-gesetz');
    assert.ok(res.length >= 1);
    assert.ok(String(res[0].url).indexOf('http') === 0);
    assert.ok(res.find((r) => r.type === 'website').thumb.includes('domain=wikipedia.org&'));
  });
});

describe('lernen/quiz', () => {
  it('buildMission erzeugt Aufgaben aller drei Typen', () => {
    const topics = FL.SUBJECTS.flatMap((s) => s.topics);
    let sawMc = false, sawCloze = false, sawMatch = false;
    topics.forEach((t) => {
      const m = FL.buildMission(t, () => 0.5);
      assert.ok(Array.isArray(m.steps) && m.steps.length > 0);
      m.steps.forEach((s) => {
        assert.ok(['mc', 'cloze', 'match'].indexOf(s.type) >= 0, 'unbekannter Typ ' + s.type);
        if (s.type === 'mc') sawMc = true;
        if (s.type === 'cloze') sawCloze = true;
        if (s.type === 'match') sawMatch = true;
        if (s.type === 'mc') {
          assert.ok(Array.isArray(s.question.options) && s.question.options.length >= 2);
          assert.ok(s.question.options.indexOf(s.question.answer) >= 0, 'Antwort nicht in Optionen');
        }
        if (s.type === 'cloze') {
          assert.ok(Array.isArray(s.question.options) && s.question.options.length >= 2);
          assert.ok(s.question.options.indexOf(s.question.answer) >= 0, 'Antwort nicht in Optionen');
        }
        if (s.type === 'match') {
          assert.ok(Array.isArray(s.question.pairs) && s.question.pairs.length >= 1);
          s.question.pairs.forEach((p) => assert.ok(p.left && p.right));
        }
      });
    });
    assert.ok(sawMc && sawCloze && sawMatch, 'Mission muss MC, Zuordnung und Lückentext enthalten');
  });
});

describe('lernen/gamification', () => {
  it('levelFromXp / levelProgress', () => {
    assert.equal(FL.levelFromXp(0), 1);
    assert.equal(FL.levelFromXp(99), 1);
    assert.equal(FL.levelFromXp(100), 2);
    assert.equal(FL.levelFromXp(399), 2);
    assert.equal(FL.levelFromXp(400), 3);
    const lp = FL.levelProgress(150);
    assert.equal(lp.level, 2);
    assert.ok(lp.xp >= 100 && lp.xp < 400);
  });
  it('dayKey ist lokales YYYY-MM-DD', () => {
    const k = FL.dayKey(new Date(2026, 10, 26));
    assert.equal(k, '2026-11-26');
  });
  it('streakAfter: gleicher Tag / gestriger Tag / Reset', () => {
    const today = new Date();
    assert.equal(FL.streakAfter({ streak: 3, lastDay: FL.dayKey(today) }, today).streak, 3);
    const yest = new Date(Date.now() - 24 * 60 * 60 * 1000);
    assert.equal(FL.streakAfter({ streak: 3, lastDay: FL.dayKey(yest) }, today).streak, 4);
    const older = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    assert.equal(FL.streakAfter({ streak: 3, lastDay: FL.dayKey(older) }, today).streak, 1);
  });
  it('completeMission addiert XP und zaehlt Missionen', () => {
    const before = FL.createStats();
    const after = FL.completeMission(before, { xp: 25, correct: 2, answered: 2 });
    assert.equal(after.xp, 25);
    assert.equal(after.missionsDone, 1);
    assert.equal(after.correct, 2);
    assert.equal(after.answered, 2);
    assert.equal(after.level, FL.levelFromXp(25));
  });
  it('stepXp vergibt XP nur bei richtigem Halten', () => {
    const st = { type: 'mc', question: { options: ['a', 'b'], answer: 'b' } };
    assert.equal(FL.stepXp(st, true), 10);
    assert.equal(FL.stepXp(st, false), 0);
    const mst = { type: 'match', question: { pairs: [{ left: 'x', right: 'y' }, { left: 'a', right: 'b' }] } };
    assert.equal(FL.stepXp(mst, true), 10);
    assert.equal(FL.stepXp(mst, false), 0);
  });
});

describe('lernen/mission', () => {
  // Kleinstes DOM: Elemente per id, Buttons werden aus innerHTML gelesen.
  function openApp() {
    const els = {};
    const el = (id) => (els[id] ||= { id, innerHTML: '', disabled: true, classList: { add() {}, remove() {} } });
    const window = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'learn.js'), 'utf8'),
      { window, document: { getElementById: el }, esc: String, URL });
    const body = () => el('learnBody').innerHTML;
    const buttons = (cls) => [...body().matchAll(/<button([^>]*)>([^<]*)<\/button>/g)]
      .filter((m) => m[1].includes(cls))
      .map((m) => {
        const data = Object.fromEntries([...m[1].matchAll(/data-(\w+)="([^"]*)"/g)].map((d) => [d[1], d[2]]));
        return { attrs: m[1], textContent: m[2], dataset: data, classList: { add() {} }, getAttribute: (n) => data[n.slice(5)] };
      });
    return { window, el, body, buttons };
  }
  const topic = FL.SUBJECTS[0].topics[0];
  async function start() {
    const app = openApp();
    app.window.federwerkLearnOpen();
    app.window.federwerkLearnPickSubject('physik');
    app.window.federwerkLearnPickTopic(topic.id);
    await app.window.federwerkLearnStartMission();
    return app;
  }
  const answers = [...topic.questions.mc, ...topic.questions.cloze].map((q) => q.answer);
  function solveChoice(app, right) {
    const opts = app.buttons('learn-opt');
    assert.ok(opts.every((b) => !b.attrs.includes('is-answer')), 'Lösung darf nicht vorab markiert sein');
    const pick = (b) => (app.window.federwerkLearnPick || app.window.federwerkLearnPickMC)(b);
    pick(opts.find((b) => answers.includes(b.textContent) === right));
    pick(opts.find((b) => answers.includes(b.textContent))); // zweiter Klick zählt nicht mehr
  }
  function solveMatch(app) {
    const { pairs } = topic.questions.match[0];
    const tap = (text, side) => app.window.federwerkLearnMatchTap(app.buttons('learn-match-item').find((b) => b.textContent === text), side);
    tap(pairs[0].left, 'left');
    tap(pairs[1].right, 'right');
    assert.match(app.body(), /Gematcht: 0/);
    pairs.forEach((p, i) => {
      const order = app.buttons('learn-match-item').map((b) => b.textContent);
      tap(p.left, 'left');
      assert.deepEqual(app.buttons('learn-match-item').map((b) => b.textContent), order, 'Antippen mischt nicht neu');
      tap(p.right, 'right');
      assert.ok(app.body().includes('Gematcht: ' + (i + 1) + ' / ' + pairs.length));
    });
  }
  function play(app, right) {
    const steps = Number(/Aufgabe 1 \/ (\d+)/.exec(app.body())[1]);
    for (let i = 0; i < steps; i++) {
      app.el('learnNextBtn').disabled = true;
      if (app.body().includes('learn-match')) solveMatch(app);
      else solveChoice(app, right);
      assert.equal(app.el('learnNextBtn').disabled, false, 'Aufgabe ' + (i + 1) + ' lösbar');
      app.window.federwerkLearnNext();
    }
    return steps;
  }

  it('lässt sich inklusive Zuordnung bis zum Ergebnis lösen und zählt alle Aufgaben', async () => {
    const app = await start();
    const steps = play(app, true);
    assert.match(app.body(), /Mission abgeschlossen/);
    assert.equal(app.el('learnFoot').innerHTML, '', 'kein zweites Weiter nach dem Ergebnis');
    assert.ok(app.body().includes('<b>100 %</b> (' + steps + ' / ' + steps));
    const xp = (steps - 1) * 10 + topic.questions.match[0].pairs.length * 5 + 20;
    assert.ok(app.body().includes('XP <b>' + xp + '</b> verdient'), app.body());
  });
  it('falsche Antworten geben keine Punkte, auch nicht nach erneutem Klick', async () => {
    const app = await start();
    const steps = play(app, false);
    assert.ok(app.body().includes('(1 / ' + steps));
  });
});
