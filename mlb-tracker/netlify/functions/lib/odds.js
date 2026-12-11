// lib/odds.js — team-name maps and Odds API parsing (moved out of games.js unchanged in behavior)
const MLB_ID_TO_ABBR = {
  110:'BAL',111:'BOS',147:'NYY',139:'TBR',141:'TOR',
  145:'CHW',114:'CLE',116:'DET',118:'KCR',142:'MIN',
  117:'HOU',108:'LAA',133:'ATH',136:'SEA',140:'TEX',
  144:'ATL',146:'MIA',121:'NYM',143:'PHI',120:'WSN',
  112:'CHC',113:'CIN',158:'MIL',134:'PIT',138:'STL',
  109:'ARI',115:'COL',119:'LAD',135:'SDP',137:'SFG'
};
const ODDS_NAME_TO_ABBR = {
  'Baltimore Orioles':'BAL','Boston Red Sox':'BOS','New York Yankees':'NYY',
  'Tampa Bay Rays':'TBR','Toronto Blue Jays':'TOR','Chicago White Sox':'CHW',
  'Cleveland Guardians':'CLE','Detroit Tigers':'DET','Kansas City Royals':'KCR',
  'Minnesota Twins':'MIN','Houston Astros':'HOU','Los Angeles Angels':'LAA',
  'Oakland Athletics':'ATH','Athletics':'ATH','Seattle Mariners':'SEA',
  'Texas Rangers':'TEX','Atlanta Braves':'ATL','Miami Marlins':'MIA',
  'New York Mets':'NYM','Philadelphia Phillies':'PHI','Washington Nationals':'WSN',
  'Chicago Cubs':'CHC','Cincinnati Reds':'CIN','Milwaukee Brewers':'MIL',
  'Pittsburgh Pirates':'PIT','St. Louis Cardinals':'STL','Arizona Diamondbacks':'ARI',
  'Colorado Rockies':'COL','Los Angeles Dodgers':'LAD','San Diego Padres':'SDP',
  'San Francisco Giants':'SFG'
};

// Median moneyline across the bookmakers for each game on the board.
// Returns [{ awayAbbr, homeAbbr, commenceTime, awayML, homeML }]
function parseOddsApi(data) {
  const out = [];
  for (const game of data || []) {
    const homeAbbr = ODDS_NAME_TO_ABBR[game.home_team];
    const awayAbbr = ODDS_NAME_TO_ABBR[game.away_team];
    if (!homeAbbr || !awayAbbr) continue;
    const awayMLs = [], homeMLs = [];
    for (const bm of game.bookmakers || []) {
      for (const market of bm.markets || []) {
        if (market.key !== 'h2h') continue;
        for (const o of market.outcomes || []) {
          const abbr = ODDS_NAME_TO_ABBR[o.name];
          if (abbr === awayAbbr) awayMLs.push(o.price);
          if (abbr === homeAbbr) homeMLs.push(o.price);
        }
      }
    }
    if (awayMLs.length && homeMLs.length) {
      awayMLs.sort((a, b) => a - b); homeMLs.sort((a, b) => a - b);
      out.push({ awayAbbr, homeAbbr, commenceTime: game.commence_time,
        awayML: awayMLs[Math.floor(awayMLs.length / 2)], homeML: homeMLs[Math.floor(homeMLs.length / 2)] });
    }
  }
  return out;
}
module.exports = { MLB_ID_TO_ABBR, ODDS_NAME_TO_ABBR, parseOddsApi };
