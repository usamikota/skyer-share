/* 設定。配置前にここだけ見直せばよい。 */
window.WAKASA_CONFIG = {
  // false にすると「データ投入（社内用）」は URL に何を付けても表示されない。
  // 外部に共有する配置では false を推奨。
  ALLOW_EDIT: false,

  // ALLOW_EDIT が true のとき、URL の末尾に ?edit=1 を付けた場合だけ投入画面を出す。
  // 何も付けない URL は閲覧専用。
  EDIT_PARAM: 'edit',

  // データ蓄積の目標件数
  TARGET_EVENTS: 300
};
