import { describe, expect, it } from 'vitest';
import { acceptMatch, artistMatchScore, searchTitle, titleMatchScore, versionTags } from './match.ts';
import { translitNameSimilarity } from './translit.ts';

const ok = (title: string, artists: string[], candTitle: string, candArtist: string) =>
  acceptMatch({ title, artists }, { title: candTitle, artist: candArtist }).ok;

describe('acceptMatch', () => {
  it('accepts the same song with the artist in Latin letters (Apple IL)', () => {
    expect(ok('השמלה החדשה שלי', ['רן דנקר'], 'השמלה החדשה שלי', 'Ran Danker')).toBe(true);
    expect(ok('השקט שנשאר', ['שירי מימון'], 'השקט שנשאר', 'Shiri Maimon')).toBe(true);
    expect(ok('אין מקום אחר', ['משינה'], 'אין מקום אחר', 'Mashina')).toBe(true);
    expect(ok('שדות של אירוסים', ['שלמה ארצי'], 'שדות של אירוסים', 'Shlomo Artzi')).toBe(true);
    expect(ok('אל תדאג ילד', ['התקווה 6'], 'אל תדאג ילד', 'Hatikva 6')).toBe(true);
  });

  it('accepts identical Hebrew credits and Latin songs', () => {
    expect(ok('גן סגור', ['גידי גוב', 'דויד ברוזה'], 'גן סגור', 'גידי גוב')).toBe(true);
    expect(ok('Opalite', ['Taylor Swift'], 'Opalite', 'Taylor Swift')).toBe(true);
    expect(ok('Notion', ['The Rare Occasions'], 'Notion', 'The Rare Occasions')).toBe(true);
  });

  it('accepts a credit with extra featured artists', () => {
    expect(ok('אור הירח', ['יסמין מועלם', 'טונה'], 'אור הירח', 'Yasmin Moallem & Tuna')).toBe(true);
    expect(ok('אישה קשה', ["ג'יין בורדו", 'ECHO'], 'אישה קשה (feat. ECHO)', 'Jane Bordeaux')).toBe(true);
  });

  it('ignores edition noise (remaster, single version, feat.)', () => {
    expect(ok('מספיק בנאדם - Remastered', ['מוניקה סקס'], 'מספיק בנאדם', 'Monica Sex')).toBe(true);
    expect(ok('קבעתי עם האושר - Remastered', ['אביב גפן'], 'קבעתי עם האושר (Remastered 2019)', 'Aviv Geffen')).toBe(true);
  });

  it('folds Hebrew geresh and gershayim', () => {
    expect(ok("ג'ירפות", ['ג׳ירפות'], 'ג׳ירפות', "ג'ירפות")).toBe(true);
  });

  it('accepts a transliterated title when the artist matches too', () => {
    expect(ok('לילה עיר', ['מאור כהן'], 'Layla Ir', 'Maor Cohen')).toBe(true);
  });

  it('rejects a different song by the same artist', () => {
    expect(ok('השמלה החדשה שלי', ['רן דנקר'], 'מלכת הרחבה', 'Ran Danker')).toBe(false);
    expect(ok('טיפות', ['אביב גפן'], 'עצוב בלעדייך', 'Aviv Geffen')).toBe(false);
  });

  it('rejects the same title by a different artist', () => {
    // Both are in the queue: same title, two different songs.
    expect(ok('גיבור של אמא', ['רביב כנר'], 'גיבור של אמא', 'Moshe Peretz')).toBe(false);
    expect(ok('גיבור של אמא', ['משה פרץ'], 'גיבור של אמא', 'Raviv Kaner')).toBe(false);
    expect(ok('טיפות', ['עילי בוטנר'], 'טיפות', 'Aviv Geffen')).toBe(false);
    expect(ok('Pure', ['SIENNA SPIRO'], 'Pure', 'Lorde')).toBe(false);
  });

  it('rejects remixes, live takes, karaoke and covers of a studio track', () => {
    expect(ok('השמלה החדשה שלי', ['רן דנקר'], 'השמלה החדשה שלי (Eli Matana Official Remix)', 'Ran Danker & Eli Matana')).toBe(false);
    expect(ok('השמלה החדשה שלי', ['רן דנקר'], 'רן דנקר - השמלה החדשה שלי (Eli Matana Remix Radio Edit).wav', 'Ran Danker')).toBe(false);
    expect(ok('מטריקס', ['מור'], 'מטריקס (Live)', 'Mor')).toBe(false);
    expect(ok('מטריקס', ['מור'], 'מטריקס - בהופעה', 'Mor')).toBe(false);
    expect(ok('Opalite', ['Taylor Swift'], 'Opalite (Karaoke Version)', 'Taylor Swift')).toBe(false);
    expect(ok('Opalite', ['Taylor Swift'], 'Opalite (Sped Up)', 'Taylor Swift')).toBe(false);
    expect(ok('Opalite', ['Taylor Swift'], 'Opalite (Acoustic)', 'Taylor Swift')).toBe(false);
  });

  it('rejects the studio track for a remix, but lets a live source use the studio take', () => {
    expect(ok('השמלה החדשה שלי (Remix)', ['רן דנקר'], 'השמלה החדשה שלי', 'Ran Danker')).toBe(false);
    expect(ok('זה הכל בשבילך - Live', ['כוורת'], 'זה הכל בשבילך', 'Kaveret')).toBe(true);
  });

  it('never matches when numbers differ', () => {
    expect(ok('רוק 30', ['טונה'], 'רוק 31', 'Tuna')).toBe(false);
    expect(ok('טיסה 5325', ['משה פרץ'], 'טיסה 5326', 'Moshe Peretz')).toBe(false);
  });

  it('rejects short Latin names that only look alike', () => {
    expect(ok('מטריקס', ['מור'], 'מטריקס', 'Noa')).toBe(false);
    expect(ok('נוסע', ['אליעד'], 'נוסע', 'Eden')).toBe(false);
  });
});

describe('scores', () => {
  it('ranks an exact title above a close one', () => {
    expect(titleMatchScore('אהבה', 'אהבה')).toBe(1);
    expect(titleMatchScore('אל תשאלי (מארח את בניה ברבי)', 'אל תשאלי')).toBeGreaterThan(0.9);
    expect(titleMatchScore('אהבה', 'אהבנו')).toBe(0);
  });

  it('uses Guessong artist aliases', () => {
    expect(artistMatchScore(['ויקטור מזרחי'], 'Victor Mizrahi', [['Victor Mizrahi', 'ויקטור מזרחי']])).toBe(1);
  });

  it('compares names word by word, so one shared surname is not enough', () => {
    expect(translitNameSimilarity('יהודית רביץ', 'Danny Robas')).toBeLessThan(0.8);
    expect(translitNameSimilarity('רמי קלינשטיין', 'Noam Kleinstein')).toBeLessThan(0.8);
    expect(translitNameSimilarity('נועם קלינשטיין', 'Noam Kleinstein')).toBeGreaterThanOrEqual(0.8);
    expect(translitNameSimilarity('אריק איינשטיין', 'Arik Einstein')).toBeGreaterThanOrEqual(0.8);
    expect(translitNameSimilarity('חווה אלברשטיין', 'Chava Alberstein')).toBeGreaterThanOrEqual(0.8);
  });
});

describe('helpers', () => {
  it('finds version tags in Hebrew and English', () => {
    expect([...versionTags('שיר (Eli Matana Remix)')]).toEqual(['remix']);
    expect([...versionTags('לבחור נכון - בהופעה בקיסריה 2018')]).toEqual(['live']);
    expect([...versionTags('06 - חי באולפן גלגלצ')]).toEqual(['live']);
    expect([...versionTags('עם ישראל חי')]).toEqual(['live']);
    expect([...versionTags('חיים שלי')]).toEqual([]);
    expect([...versionTags('השמלה החדשה שלי')]).toEqual([]);
  });

  it('builds a clean search title', () => {
    expect(searchTitle('מספיק בנאדם - Remastered')).toBe('מספיק בנאדם');
    expect(searchTitle('אל תשאלי (מארח את בניה ברבי)')).toBe('אל תשאלי');
    expect(searchTitle('השמלה החדשה שלי')).toBe('השמלה החדשה שלי');
  });
});

describe('spelling variants seen in the queue', () => {
  it('accepts ktiv male / haser variants with a certain artist only', () => {
    expect(ok('גניבה', ['היהודים'], 'גנבה', 'Hayehudim')).toBe(true);
    expect(ok('גניבה', ['היהודים'], 'גנבה', 'Teapacks')).toBe(false);
    expect(ok('גניבה', ['היהודים'], 'גבנה', 'Hayehudim')).toBe(false);
  });

  it('handles a feat. credit with nested brackets', () => {
    expect(ok('מיליונים', ['זהו זה', 'גידי גוב'], 'מיליונים (feat. גידי גוב, Moni Moshonov (מוני מושונוב), Avi Kushnir)', 'Zehu Ze')).toBe(true);
  });

  it('accepts a short transliterated title only on a perfect skeleton', () => {
    expect(ok('לחץ', ['ברי סחרוף'], 'Lachatz', 'Berry Sakharof')).toBe(true);
    expect(ok('לחץ', ['ברי סחרוף'], 'Rega\'im', 'Berry Sakharof')).toBe(false);
    expect(ok('יש לך אותי', ['תיסלם'], 'Yesh Lach Oti', 'T-SLAM')).toBe(false); // translated band name, no alias
    expect(
      acceptMatch({ title: 'יש לך אותי', artists: ['תיסלם'] }, { title: 'Yesh Lach Oti', artist: 'T-SLAM' }, [['תיסלם', 'T-SLAM']]).ok,
    ).toBe(true);
  });

  it('treats artist names that differ only by spaces as the same', () => {
    expect(ok('Kings & Queens', ['ChinChin'], 'Kings & Queens', 'Chin Chin')).toBe(true);
    expect(ok('Kings & Queens', ['ChinChin'], 'Kings & Queens', 'Ava Max')).toBe(false);
  });
});

describe('arrangements and credits', () => {
  it('rejects an orchestral re-recording of a band track', () => {
    expect(ok('יש לך אותי', ['תיסלם'], 'יש לך אותי', 'The Israel Symphony Orchestra Rishon Lezion & T-SLAM')).toBe(false);
  });

  it('keeps what follows a feat. credit', () => {
    expect(ok('שמש תיכנס - גלגלייב', ['קרן פלס', 'עדן חסון'], 'שמש תיכנס (feat. Eden Hason) [גלגלייב]', 'Keren Peles')).toBe(true);
    expect(ok('שמש תיכנס', ['קרן פלס'], 'שמש תיכנס (feat. Eden Hason) [גלגלייב]', 'Keren Peles')).toBe(false);
  });
});

describe('main artist', () => {
  it("rejects a recording that lacks the song's main artist", () => {
    expect(ok('חלליות - Bonus Track', ['חנן בן ארי', 'ברי סחרוף'], 'Chalaliyot', 'Berry Sakharof')).toBe(false);
    expect(ok('אל תעזבי ידיים - קיסריה 2019', ['ישי ריבו', 'עקיבא'], 'אל תעזבי ידיים', 'Akiva')).toBe(false);
    expect(ok('גיבור של אמא', ['רביב כנר', 'הכוכב הבא'], 'גיבור של אמא', 'הכוכב הבא & Hamsa')).toBe(false);
  });

  it('finds the main artist inside a longer credit', () => {
    expect(ok('להאמין', ['דולי ופן', 'עידן רייכל'], 'להאמין', 'Doli & Penn & Idan Raichel')).toBe(true);
    expect(ok('נעים עכשיו', ['עילי בוטנר וילדי החוץ', 'עילי בוטנר'], 'נעים עכשיו', 'Elai Botner and Yaldei Hachutz & Elai Botner')).toBe(true);
    expect(ok('ניקח לנו יום', ['דה וויס ישראל', 'רננה חובב'], 'ניקח לנו יום', 'The Voice Israel & Renana Hovav')).toBe(true);
    expect(ok('תל אביב זה אני ואת', ['אמיר ובן', "ג'יין בורדו"], 'תל אביב זה אני ואת', 'Amir Ve Ben, Jane Bordeaux & Amir Sade')).toBe(true);
  });
});
