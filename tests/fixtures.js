// 手寫離線樣本，不是模型輸出，也不是官方指定的文法表。
const scenario = '久別重逢的朋友到拉麵店，吧台兩端各有一席，桌位需等二十分鐘';
const words = (entries) => entries.map(([word, reading, meaning_zh, note]) => ({ word, reading, meaning_zh, note }));

function ramen(advanced, turns) {
  const script = [
    ['まだ間に合いますか。', 'まだまにあいますか。', 'Mada ma ni aimasu ka.', '現在還來得及嗎？'],
    ['はい、まだご注文いただけますよ。', 'はい、まだごちゅうもんいただけますよ。', 'Hai, mada gochūmon itadakemasu yo.', '可以，還能點餐喔。'],
    ['二人なんですが、今から入れますか。', 'ふたりなんですが、いまからはいれますか。', 'Futari nan desu ga, ima kara hairemasu ka.', '我們兩位，現在能入座嗎？'],
    ['テーブル席でしたら、二十分ほどお待ちいただきます。', 'テーブルせきでしたら、にじゅっぷんほどおまちいただきます。', 'Tēburuseki deshitara, nijuppun hodo omachi itadakimasu.', '如果是桌位，要請您等二十分鐘左右。'],
    ['テーブルだと、二十分待ちなんですね。', 'テーブルだと、にじゅっぷんまちなんですね。', 'Tēburu da to, nijuppun machi nan desu ne.', '桌位要等二十分鐘啊。'],
    ...(advanced ? [
      ['今すぐご案内できなくもないんですが、カウンターの両端に一席ずつでして……',
        'いますぐごあんないできなくもないんですが、カウンターのりょうはしにいっせきずつでして……',
        'Ima sugu goannai dekinaku mo nai n desu ga, kauntā no ryōhashi ni isseki zutsu deshite…',
        '現在要帶兩位入座也不是不行，只是吧台兩端各有一個位子……'],
      ['よほど急いでいるならいざ知らず、久しぶりに会って、端と端というのもねえ……',
        'よほどいそいでいるならいざしらず、ひさしぶりにあって、はしとはしというのもねえ……',
        'Yohodo isoide iru nara iza shirazu, hisashiburi ni atte, hashi to hashi to iu no mo nē…',
        '要是真的很趕，那還另當別論，難得見面，卻一人坐一頭，這也……'],
    ] : [
      ['今なら、カウンターの両端に一席ずつ空いています。', 'いまなら、カウンターのりょうはしにいっせきずつあいています。', 'Ima nara, kauntā no ryōhashi ni isseki zutsu aite imasu.', '現在吧台兩端各有一個空位。'],
      ['離れて座るくらいなら、テーブルが空くまで待ちます', 'はなれてすわるくらいなら、テーブルがあくまでまちます', 'Hanarete suwaru kurai nara, tēburu ga aku made machimasu.', '與其分開坐，我寧願等到桌位空出來。'],
    ]),
    ['では、こちらの順番待ちの用紙にお名前をご記入ください。', 'では、こちらのじゅんばんまちのようしにおなまえをごきにゅうください。', 'Dewa, kochira no junbanmachi no yōshi ni onamae o gokinyū kudasai.', '那麼，請在這張候位單上填寫姓名。'],
  ];
  return {
    title_ja: 'ラーメン店での席選び', title_zh: '離線示例・拉麵店候位', setting_zh: scenario,
    dialogue: script.slice(-turns).map(([ja, reading, romaji, zh], i) => ({
      speaker: i % 2 ? '店員' : '客', gender: i % 2 ? 'female' : 'male', ja, reading, romaji, zh,
    })),
    vocab: words([
      ['両端', 'りょうはし', '兩端', '吧台兩端各有空位，兩人無法相鄰。'],
      ['一席ずつ', 'いっせきずつ', '各一席', 'ずつ 表示每一端的座位數。'],
      ...(advanced ? [
        ['よほど', 'よほど', '相當、非常', '把例外情形的門檻拉高，並未肯定自己很趕。'],
        ['久しぶりに', 'ひさしぶりに', '隔了好久才', '暗示難得能一起聊天。'],
      ] : [
        ['離れて座る', 'はなれてすわる', '分開坐', '離れて 描述兩個人的位置關係。'],
        ['空く', 'あく', '空出來', '指桌位從有人使用變成可入座。'],
      ]),
    ]),
    grammar_tips: advanced ? [
      '「できなくもない」用雙重否定保留可行性，「でして……」把不方便之處留給客人衡量。',
      '「ならいざ知らず」把特別趕時間列為例外。「久しぶり」與分坐兩端相衝突，「というのもねえ……」省略負面評價，店員可推知對方婉拒分坐。',
    ] : ['「くらいなら」先提出較不願接受的選項，再以「待ちます」直接說出選擇。「まで」標出等候的終點。'],
    image_prompt: 'Offline sample of two friends at a restaurant entrance.',
  };
}

// 舊級別只驗證請求與欄位傳遞。假回應沒有任何級別標籤。
function sample(code, turns) {
  if (code === 'N1' || code === 'N2') return ramen(code === 'N1', turns);
  const dialogue = [
    ['おはようございます。', 'おはようございます。', 'Ohayō gozaimasu.', '早安。'],
    ['おはようございます。', 'おはようございます。', 'Ohayō gozaimasu.', '早安。'],
    ['今日は何時までですか。', 'きょうはなんじまでですか。', 'Kyō wa nanji made desu ka.', '今天到幾點？'],
    ['五時までです。', 'ごじまでです。', 'Goji made desu.', '到五點。'],
    ['ありがとうございます。', 'ありがとうございます。', 'Arigatō gozaimasu.', '謝謝。'],
    ['どういたしまして。', 'どういたしまして。', 'Dō itashimashite.', '不客氣。'],
  ].map(([ja, reading, romaji, zh], i) => ({
    speaker: i % 2 ? '受付' : '客', gender: i % 2 ? 'female' : 'male', ja, reading, romaji, zh,
  }));
  return {
    title_ja: '受付で', title_zh: '離線示例・詢問時間', setting_zh: '在櫃檯詢問服務時間。',
    dialogue: dialogue.slice(-turns),
    vocab: words([
      ['今日', 'きょう', '今天', '詢問當天的安排。'], ['何時', 'なんじ', '幾點', '用來詢問時刻。'],
      ['五時', 'ごじ', '五點', '用數字加時說明時刻。'], ['まで', 'まで', '到', '指截止時間。'],
    ]),
    grammar_tips: ['「五時まで」以「まで」指出服務結束的時間。'], image_prompt: 'Offline counter.',
  };
}

// New lessons have explicit IDs. Legacy fixtures above exercise old file reads.
function pairedSample(code, turns) {
  const lesson = sample(code, turns);
  lesson.dialogue = lesson.dialogue.map(({ ja, reading, romaji, zh }, i) => ({
    speakerId: i % 2 ? 'B' : 'A', speaker: i % 2 ? '葵' : '悠', ja, reading, romaji, zh,
  }));
  return lesson;
}

module.exports = { sample, pairedSample, scenario };
