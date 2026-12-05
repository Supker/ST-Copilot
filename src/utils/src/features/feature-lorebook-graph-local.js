import { canonical } from '../ui/ui-expansion.js';
import { promptHash } from '../utils/util-text.js';

// Structural break sentinel used to prevent multiword matching across macros, block tags, and URLs.
const BREAK_SENTINEL = '\u241E';

const STRUCTURAL_PREFIX_RE =
    /^(?:character|npc|pc|location|place|city|town|village|region|organization|organisation|faction|guild|order|item|artifact|weapon|concept|event|lore|misc|entry|note|world|quest|spell|creature|monster|race|species|deity|god|person|group)\s*[:\-—–]\s+/iu;
const STRUCTURAL_SUFFIX_RE =
    /\s*\((?:character|npc|pc|location|place|city|region|organization|organisation|faction|guild|item|artifact|weapon|concept|event|lore|misc|entry|note|person|group)\)\s*$/iu;

const TITLE_ABBRS = new Set([
    'dr', 'st', 'mr', 'mrs', 'ms', 'prof', 'sgt', 'capt', 'cmdr', 'lt', 'maj', 'col', 'gen', 'rev', 'adm', 'sr', 'jr',
    'det', 'insp', 'supt', 'cpl', 'pvt', 'ens', 'gov', 'sen', 'rep', 'pres', 'sec', 'amb', 'hon', 'fr', 'br', 'msgr', 'dept', 'no', 'mt', 'ft',
]);

const MODALS = new Set(['may', 'will', 'can', 'shall', 'must', 'might', 'could', 'would', 'should']);
const MONTHS_AND_DAYS = new Set([
    'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
]);
const TEMPORAL_PREPS = new Set([
    'in', 'during', 'of', 'until', 'since', 'before', 'after', 'every', 'last', 'next', 'early', 'mid', 'late', 'by', 'on',
]);
const OBJECT_DETERMINERS = new Set([
    'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'our', 'their', 'its',
    'some', 'any', 'all', 'every', 'each', 'us', 'me', 'him', 'them', 'it', 'fresh', 'new', 'more', 'extra', 'additional',
]);
const PREPOSITIONS = new Set([
    'in', 'of', 'for', 'to', 'from', 'with', 'without', 'under', 'over', 'between', 'among', 'within',
    'across', 'through', 'beyond', 'toward', 'towards', 'against', 'upon', 'by', 'into', 'onto', 'about',
]);
const QUESTION_PRONOUNS = new Set([
    'i', 'we', 'you', 'he', 'she', 'they', 'it', 'there', 'the', 'a', 'an', 'this', 'that', 'my', 'our', 'your', 'his', 'her', 'their',
]);

const IMPERATIVE_HOMOGRAPHS = new Set([
    'grant', 'order', 'watch', 'guard', 'mark', 'chase', 'march', 'grace', 'hope', 'wish', 'forge',
    'seal', 'lock', 'bridge', 'ward', 'shelter', 'harbor', 'shield', 'spear', 'lance', 'crown',
    'ring', 'light', 'spark', 'shadow', 'veil', 'mask', 'cloak', 'mirror', 'echo', 'drift', 'pulse',
    'mint', 'note', 'log', 'file', 'record', 'report', 'dispatch', 'name', 'place', 'cross', 'pass',
]);

const COMPOUND_HEAD_NOUNS = new Set([
    'petals', 'petal', 'gatherers', 'gatherer', 'length', 'leaves', 'leaf', 'thorns', 'thorn', 'blooms', 'bloom',
    'trees', 'tree', 'wood', 'woods', 'clouds', 'cloud', 'smoke', 'dust', 'feathers', 'feather', 'nests', 'nest',
    'flocks', 'flock', 'packs', 'pack', 'herds', 'herd', 'swarms', 'swarm', 'mines', 'mine', 'ores', 'ore',
    'coins', 'coin', 'walls', 'wall', 'gates', 'gate', 'roads', 'road', 'waters', 'water', 'waves', 'wave',
    'winds', 'wind', 'storms', 'storm', 'fires', 'fire', 'flames', 'flame', 'sparks', 'spark', 'shadows',
    'lights', 'rings', 'bells', 'horns', 'blades', 'swords', 'arrows', 'shields', 'stones', 'rocks',
    'crystals', 'gems', 'pearls', 'shells', 'scales', 'wings', 'claws', 'fangs', 'eyes', 'hands', 'bones',
    'blood', 'breath', 'songs', 'tales', 'myths', 'legends', 'laws', 'rules', 'codes', 'oaths', 'vows',
    'prayers', 'spells', 'runes', 'glyphs', 'rituals', 'festivals', 'markets', 'guilds', 'orders',
    'councils', 'courts', 'halls', 'towers', 'spires', 'bridges', 'ships', 'vessels', 'crews', 'bands',
    'guards', 'knights', 'priests', 'mages', 'scouts', 'hunters', 'archers', 'rangers', 'smiths', 'bakers',
    'merchants', 'traders', 'runners', 'riders', 'pilots', 'sailors', 'miners', 'farmers', 'scholars',
    'students', 'apprentices', 'garden', 'gardens', 'oil', 'tea', 'water', 'bush', 'bushes', 'hedge', 'hedges',
    'powder', 'pit', 'pits', 'heap', 'heaps', 'drift', 'drifts', 'fall', 'falls', 'tide', 'tides', 'season',
]);

const AGENTIVE_VERBS = new Set([
    'gave', 'give', 'gives', 'refused', 'refuse', 'refuses', 'accepted', 'accept', 'accepts',
    'delivered', 'deliver', 'delivers', 'spoke', 'speak', 'speaks', 'said', 'say', 'says',
    'asked', 'ask', 'asks', 'told', 'tell', 'tells', 'replied', 'reply', 'replies',
    'answered', 'answer', 'answers', 'warned', 'warn', 'warns', 'praised', 'praise', 'praises',
    'thanked', 'thank', 'thanks', 'met', 'meet', 'meets', 'visited', 'visit', 'visits',
    'arrived', 'arrive', 'arrives', 'left', 'leave', 'leaves', 'departed', 'depart', 'departs',
    'traveled', 'travelled', 'travel', 'travels', 'walked', 'walk', 'walks', 'ran', 'run', 'runs',
    'rode', 'ride', 'rides', 'fled', 'flee', 'flees', 'entered', 'enter', 'enters',
    'exited', 'exit', 'exits', 'returned', 'return', 'returns', 'stayed', 'stay', 'stays',
    'waited', 'wait', 'waits', 'watched', 'watch', 'watches', 'guarded', 'guard', 'guards',
    'patrolled', 'patrol', 'patrols', 'scouted', 'scout', 'scouts', 'tracked', 'track', 'tracks',
    'hunted', 'hunt', 'hunts', 'fought', 'fight', 'fights', 'wielded', 'wield', 'wields',
    'forged', 'forge', 'forges', 'built', 'build', 'builds', 'crafted', 'craft', 'crafts',
    'brewed', 'brew', 'brews', 'fermented', 'ferment', 'ferments', 'baked', 'bake', 'bakes',
    'wove', 'weave', 'weaves', 'wrote', 'write', 'writes', 'signed', 'sign', 'signs',
    'stamped', 'stamp', 'stamps', 'read', 'reads', 'studied', 'study', 'studies',
    'taught', 'teach', 'teaches', 'mentored', 'mentor', 'mentors', 'trained', 'train', 'trains',
    'healed', 'heal', 'heals', 'treated', 'treat', 'treats', 'cured', 'cure', 'cures',
    'saved', 'save', 'saves', 'rescued', 'rescue', 'rescues', 'helped', 'help', 'helps',
    'aided', 'aid', 'aids', 'served', 'serve', 'serves', 'ruled', 'rule', 'rules',
    'governed', 'govern', 'governs', 'commanded', 'command', 'commands', 'led', 'lead', 'leads',
    'founded', 'found', 'founds', 'owned', 'own', 'owns', 'kept', 'keep', 'keeps',
    'held', 'hold', 'holds', 'carried', 'carry', 'carries', 'brought', 'bring', 'brings',
    'sent', 'send', 'sends', 'passed', 'pass', 'passes', 'handed', 'hand', 'hands',
    'stole', 'steal', 'steals', 'hid', 'hide', 'hides', 'concealed', 'conceal', 'conceals',
    'discovered', 'discover', 'discovers', 'investigated', 'investigate', 'investigates',
    'examined', 'examine', 'examines', 'inspected', 'inspect', 'inspects',
    'confirmed', 'confirm', 'confirms', 'reported', 'report', 'reports', 'logged', 'log', 'logs',
    'bypassed', 'bypass', 'bypasses', 'escaped', 'escape', 'escapes', 'survived', 'survive', 'survives',
    'died', 'die', 'dies', 'lived', 'live', 'lives', 'worked', 'work', 'works',
    'rested', 'rest', 'rests', 'slept', 'sleep', 'sleeps', 'ate', 'eat', 'eats',
    'drank', 'drink', 'drinks', 'smiled', 'smile', 'smiles', 'laughed', 'laugh', 'laughs',
    'wept', 'weep', 'weeps', 'sang', 'sing', 'sings', 'played', 'play', 'plays',
    'swore', 'swear', 'swears', 'pledged', 'pledge', 'pledges', 'promised', 'promise', 'promises',
    'vowed', 'vow', 'vows', 'decided', 'decide', 'decides', 'chose', 'choose', 'chooses',
    'agreed', 'agree', 'agrees', 'insisted', 'insist', 'insists', 'claimed', 'claim', 'claims',
    'demanded', 'demand', 'demands', 'ordered', 'order', 'orders', 'requested', 'request', 'requests',
    'invited', 'invite', 'invites', 'summoned', 'summon', 'summons', 'dismissed', 'dismiss', 'dismisses',
    'banished', 'banish', 'banishes', 'exiled', 'exile', 'exiles', 'arrested', 'arrest', 'arrests',
    'captured', 'capture', 'captures', 'freed', 'free', 'frees', 'released', 'release', 'releases',
    'pardoned', 'pardon', 'pardons', 'killed', 'kill', 'kills', 'slew', 'slay', 'slays',
    'murdered', 'murder', 'murders', 'assassinated', 'assassinate', 'assassinates',
    'betrayed', 'betray', 'betrays', 'deceived', 'deceive', 'deceives', 'tricked', 'trick', 'tricks',
    'bribed', 'bribe', 'bribes', 'paid', 'pay', 'pays', 'bought', 'buy', 'buys',
    'sold', 'sell', 'sells', 'traded', 'trade', 'trades', 'borrowed', 'borrow', 'borrows',
    'lent', 'lend', 'lends', 'owed', 'owe', 'owes', 'won', 'win', 'wins', 'lost', 'lose', 'loses',
    'crossed', 'cross', 'crosses', 'climbed', 'climb', 'climbs', 'sailed', 'sail', 'sails',
    'piloted', 'pilot', 'pilots', 'drove', 'drive', 'drives', 'cast', 'casts', 'defended', 'defend', 'defends',
    'protected', 'protect', 'protects', 'repaired', 'repair', 'repairs', 'unlocked', 'unlock', 'unlocks',
    'opened', 'open', 'opens', 'closed', 'close', 'closes', 'sealed', 'seal', 'seals',
    'persuaded', 'persuade', 'persuades', 'convinced', 'convince', 'convinces', 'advised', 'advise', 'advises',
    'assisted', 'assist', 'assists', 'negotiated', 'negotiate', 'negotiates', 'took', 'take', 'takes',
    'appeared', 'appear', 'appears', 'funded', 'fund', 'funds', 'ratified', 'ratify', 'ratifies',
]);

const PERSON_ROLE_NOUNS = new Set([
    'seer', 'priest', 'priestess', 'knight', 'lord', 'lady', 'king', 'queen', 'prince', 'princess',
    'duke', 'duchess', 'baron', 'earl', 'count', 'magistrate', 'captain', 'commander', 'general',
    'marshal', 'warden', 'guard', 'guardian', 'sentinel', 'scout', 'ranger', 'hunter', 'archer',
    'spy', 'assassin', 'thief', 'rogue', 'smuggler', 'pirate', 'mercenary', 'warrior', 'soldier',
    'paladin', 'mage', 'wizard', 'witch', 'warlock', 'sorcerer', 'alchemist', 'healer', 'doctor',
    'surgeon', 'medic', 'apothecary', 'oracle', 'prophet', 'sage', 'scholar', 'scribe', 'archivist',
    'curator', 'bard', 'singer', 'smith', 'blacksmith', 'baker', 'brewer', 'carpenter', 'weaver',
    'tailor', 'merchant', 'trader', 'broker', 'courier', 'messenger', 'runner', 'rider', 'pilot',
    'sailor', 'farmer', 'miner', 'mayor', 'governor', 'chancellor', 'director', 'overseer', 'chief',
    'leader', 'master', 'mistress', 'mentor', 'teacher', 'apprentice', 'student', 'servant', 'steward',
    'diplomat', 'envoy', 'ambassador', 'judge', 'arbiter', 'bailiff', 'provost', 'prefect', 'syndic',
    'elder', 'monk', 'nun', 'cleric', 'traveler', 'traveller', 'wanderer', 'exile', 'outcast',
    'man', 'woman', 'boy', 'girl', 'child', 'person', 'figure', 'hero', 'villain', 'ruler', 'monarch',
    'founder', 'heir', 'successor', 'ally', 'rival', 'enemy', 'friend', 'brother', 'sister', 'father', 'mother',
    'husband', 'wife', 'son', 'daughter', 'cousin', 'uncle', 'aunt', 'keeper', 'watcher', 'carrier',
    'quartermaster', 'wheelwright', 'stablemaster', 'cartographer', 'brewmaster', 'clockmaker', 'hacker',
]);

const GENERIC_TRIGGER_HEADS = new Set([
    'training', 'work', 'making', 'festival', 'operations', 'operation', 'capital', 'hub', 'system', 'systems',
    'magic', 'spells', 'spell', 'lore', 'history', 'combat', 'battle', 'warfare', 'trade', 'economy',
    'politics', 'religion', 'culture', 'geography', 'weather', 'travel', 'food', 'clothing', 'weapons',
    'armor', 'items', 'skills', 'abilities', 'stats', 'rules', 'notes', 'summary', 'info', 'information',
    'background', 'appearance', 'personality', 'services', 'service', 'business', 'craft', 'crafts',
    'farming', 'mining', 'fishing', 'hunting', 'cooking', 'healing', 'alchemy', 'ritual', 'rituals',
    'ceremony', 'practice', 'study', 'research', 'exploration', 'diplomacy', 'medicine', 'engineering',
    'maintenance', 'security', 'transport', 'shipping', 'storage', 'administration', 'management',
    'duty', 'duties', 'tasks', 'task', 'jobs', 'job', 'activity', 'activities', 'event', 'events',
    'dueling', 'sparring', 'forging', 'brewing', 'baking', 'weaving', 'carving', 'sailing',
    'smuggling', 'poaching', 'dredging', 'harvesting', 'gathering', 'collecting', 'tracking', 'scouting',
    'butchering', 'slaughter', 'gambling', 'penalties', 'penalty', 'audit', 'costs', 'cost', 'prices',
    'response', 'dynamics', 'overview', 'hooks', 'rumors', 'rumours', 'mechanics', 'tiers', 'tier',
    'up', 'down', 'out', 'off', 'in', 'on', 'outside', 'inside', 'near', 'around',
]);

const NON_ENTITY_EDGE_PREPS = new Set([
    'outside', 'inside', 'near', 'around', 'below', 'under', 'above', 'between', 'among', 'behind', 'beyond',
    'before', 'after', 'during', 'without', 'against', 'across', 'through', 'into', 'onto', 'upon', 'from',
    'up', 'down', 'out', 'off', 'away', 'back',
]);

const HONORIFIC_TITLES = new Set([
    'king', 'queen', 'prince', 'princess', 'emperor', 'empress', 'duke', 'duchess', 'archduke', 'baron', 'baroness',
    'earl', 'count', 'countess', 'viscount', 'marquis', 'lord', 'lady', 'sir', 'dame', 'master', 'mistress',
    'grandmaster', 'guildmaster', 'headmaster', 'chairman', 'chairwoman', 'chancellor', 'director', 'president',
    'governor', 'mayor', 'minister', 'ambassador', 'senator', 'consul', 'prefect', 'provost', 'syndic', 'judge',
    'magistrate', 'general', 'commander', 'captain', 'colonel', 'major', 'lieutenant', 'sergeant', 'corporal',
    'admiral', 'marshal', 'warden', 'inspector', 'detective', 'chief', 'boss', 'warchief', 'overseer', 'professor',
    'doctor', 'dr.', 'prof.', 'mr.', 'mrs.', 'ms.', 'miss', 'st.', 'saint', 'saintess', 'pope', 'archbishop',
    'bishop', 'cardinal', 'abbot', 'father', 'mother', 'brother', 'sister', 'elder', 'high', 'priest', 'priestess',
    'archmage', 'paladin', 'knight', 'house', 'clan', 'family', 'the', 'of', 'a', 'an', 'by', 'to', 'for', 'with',
    'and', 'or', 'from', 'at', 'in', 'on', 'as', 'like', 'than', 'about', 'against', 'toward', 'towards',
]);

const GENERIC_COLON_RHS = new Set([
    'overview', 'notes', 'summary', 'history', 'lore', 'rules', 'guide', 'details', 'info', 'information',
    'background', 'appearance', 'personality', 'abilities', 'stats', 'description', 'mechanics', 'basics',
]);

const INSTITUTIONAL_PROPER_HEADS = new Set([
    'church', 'cathedral', 'senate', 'parliament', 'inquisition', 'conclave', 'synod', 'admiralty',
    'republic', 'federation', 'confederacy', 'covenant', 'brotherhood', 'sisterhood', 'vanguard',
    'legion', 'armada', 'crusade', 'pantheon', 'steppes',
]);

const COMMON_ENGLISH_WORDS = new Set((
    'the a an and or but nor for yet so of in to on at by with from as into onto upon over under between among through during before after since until while because although though if unless than that this these those who whom whose which what when where why how ' +
    'i me my mine we us our ours you your yours he him his she her hers it its they them their theirs ' +
    'be am is are was were been being have has had do does did will would shall should may might can could must ' +
    'not no yes all some any every each both few more most many much other another such own same only just even also still already now then here there up down out off away back again very too well outside inside near around ' +
    'hope faith grace joy mercy honor honour justice truth fate destiny fortune chance valor patience prudence charity glory peace harmony silence order chaos void abyss doom wrath pride envy greed sloth lust fear dread sorrow grief bliss wonder dream memory echo whisper voice soul spirit mind heart blood bone flesh breath life death birth age time era dawn dusk noon night day morning evening midnight twilight sunset sunrise shadow shade light dark darkness glow spark flame fire ember ash cinder smoke mist fog cloud rain snow ice frost hail wind gale storm thunder lightning tempest breeze vapor dew week month year calendar season ' +
    'january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday ' +
    'rose lily iris ivy violet daisy poppy fern moss thorn briar oak elm pine birch willow alder rowan cedar maple holly laurel sage mint basil clover reed leaf branch root bark seed flower petal bloom blossom forest wood woods grove glade meadow field valley vale glen hill peak ridge cliff crag stone rock pebble sand dust clay mud mire marsh fen bog swamp river stream brook creek lake pond pool spring well sea ocean tide wave surf coast shore bay cove island isle reef cave cavern pit chasm gorge rift canyon steppe savannah desert oasis strait plains plain pass ford bridge road path trail way lane street avenue alley slum square court plaza gate wall tower spire keep castle fort citadel stronghold palace hall chamber vault crypt tomb grave shrine temple chapel church cathedral basilica abbey cloister sanctuary altar hearth forge kiln mill mine quarry dock port harbor harbour pier quay ship boat vessel craft barge skiff cutter ' +
    'tavern inn pub bar brothel bathhouse colosseum coliseum arena stadium stable ranch farm orphanage bakery smithy apothecary emporium shop store stall bazaar boutique warehouse storehouse cellar basement sewer barracks garrison checkpoint gatehouse watchtower lighthouse brewery winery tannery butchery academy university college school library archive monastery convent cemetery graveyard necropolis ruin ruins estate mansion manor caravan ' +
    'dove raven crow hawk falcon eagle owl kestrel sparrow robin wren swan crane heron gull jay lark finch starling serpent snake viper adder wolf fox bear lion tiger panther leopard lynx cat hound dog stag deer hart doe boar ram bull ox horse mare stallion colt mule hare rabbit badger otter beaver marten ferret weasel rat mouse bat spider moth wasp bee ant beetle whale shark pike carp trout eel crab snail shell ' +
    'human mortal demon demonic angel angelic undead skeleton zombie fiend devil behemoth monster creature beast ' +
    'pearl ruby jade amber opal onyx garnet topaz quartz beryl agate flint slate shale chalk marble granite basalt obsidian crystal glass mirror gold silver bronze copper brass iron steel tin lead zinc cobalt nickel mercury sulfur salt coal soot oil wax tar pitch ink dye paint silk velvet linen wool leather fur hide pelt scale feather horn ivory coral stamina ' +
    'red blue green black white grey gray brown yellow orange purple crimson scarlet azure indigo sapphire emerald golden silvery pale bright dim clear pure wild cold warm hot cool dry wet deep high low long short old new young great grand little small big large vast true false free fair fine keen swift quiet still silent lone hollow broken fallen lost hidden secret ancient elder first last second third fourth fifth north south east west northern southern eastern western upper lower inner outer holy sacred cursed blessed female male tribal ' +
    'hunter archer ranger scout tracker warden guard guardian watch watcher sentinel knight paladin squire page soldier warrior fighter champion hero rogue thief bandit pirate smuggler spy assassin killer mercenary captain marshal general admiral commander major colonel sergeant corporal officer chief boss leader master mistress lord lady king queen prince princess duke duchess baron earl count countess emperor empress sovereign monarch ruler regent chancellor minister consul prefect provost magistrate judge arbiter justiciar bailiff reeve mayor governor syndic elder priest cleric clergy monk nun abbot bishop archbishop pope cardinal deacon seer oracle prophet sage scholar scribe archivist curator mage wizard witch warlock sorcerer enchanter necromancer summoner shaman druid alchemist healer doctor surgeon medic apothecary herbalist smith blacksmith mason carpenter weaver tailor baker brewer butcher miller miner farmer shepherd fisher sailor pilot driver rider courier messenger runner peddler merchant trader broker banker clerk receptionist steward servant maid butler cook host guest stranger traveler traveller wanderer pilgrim exile outcast refugee prisoner captive slave bard singer dancer actor painter sculptor poet writer author artist student apprentice initiate novice pupil teacher mentor tutor instructor professor dean director overseer foreman engineer mechanic technician analyst agent fixer hacker user admin player system ' +
    'overlord goddess god deity saint saintess jester clown fool courtesan informant inquisitor gladiator highwayman brigand outlaw peasant citizen noble nobility aristocrat courtier vassal retainer templar crusader berserker samurai ninja adventurer ' +
    'note entry record file log report memo letter book tome manual codex chronicle annals ledger charter treaty accord pact oath vow law code rule edict decree statute act bill contract allowance debt bounty crime criminal tax tithe tariff custom customs audit loan loaner gear equipment material tier rank exam promotion counter armory contraband slavery auction collar ward seal mark sign sigil glyph rune crest banner flag badge crown scepter throne ring amulet talisman charm relic artifact accessory blade sword dagger knife axe spear lance halberd bow arrow bolt shield helm armor cloak robe hood mask veil lantern lamp torch candle beacon bell horn drum flute harp lute prism lens orb sphere cube rod staff wand vial flask potion elixir cup chalice coin money cost price wage salary fee fine bribe ransom loot treasure vault treasury mint scale key lock chain rope net trap snare cage wheel cart wagon carriage sled train pipe mount horde arc arch line circle star sun moon sky earth world realm land kingdom empire theocracy province county barony border frontier frontline horizon zenith nadir eclipse solstice equinox spring summer autumn winter whetstone inventory ' +
    'grant chase wade drew cole finn dale heath frank miles nick pierce ray rex roy victor ward bill bob clay gene guy jack max pat rich rob rod ' +
    'work training combat battle war trade market guild clan house council conclave syndicate consortium union compact league alliance coalition corps crew band gang cabal cult sect refuge shelter haven fortress rampart causeway viaduct aqueduct canal sluice weir ferry crossing span archway footbridge cableway trestle shaft seam adit tunnel gallery cistern reservoir fumarole crevasse glacier avalanche festival fair feast banquet vigil parade gala jubilee concourse recital quest inquiry trial hunt patrol raid siege blockade strike riot feud quarrel dispute clash crisis incident event register catalogue almanac dossier dispatch manifest cable tale story myth legend song ballad hymn prayer blessing curse spell ritual magic power force energy flux surge grid array network core hub deck lab yard dockyard drydock station outpost habitat colony sector zone region district quarter city town village hamlet camp post dungeon labyrinth passage secret rumor hook ' +
    'bread loaf meat fish fruit herb grain water wine ale beer stout milk tea coffee honey sugar spice cloth fabric thread yarn cord string tape paper parchment vellum scroll sheet card map chart plan blueprint diagram sketch model replica sample shard fragment piece part bit drop flash curve bend turn twist loop knot link bond tie join crack fracture breach tear rip cut slice wound scar burn stain spot dot dash stroke row column stack pile heap mound bank dune slope grade angle corner edge rim mouth neck head face eye ear nose hand arm leg foot wing tail claw fang beak skin peel husk pod cone nut berry apple pear plum peach cherry grape fig date olive acorn spore pollen nectar sap resin gum tallow soap lye lime loam silt ooze slurry slag ingot bar brick tile boulder gravel grit powder flour straw hay rush grass turf sod lawn hedge bush shrub vine weed lichen fungus mold mushroom yeast algae kelp patch ' +
    'harvest making craft farming mining logging hunting fishing cooking healing breeding taming slaving smuggling poaching gambling butchering provincial orbital corporate civic imperial royal municipal national public private commercial industrial agricultural military naval arcane magical tactical strategic annual seasonal underground underbelly'
).split(/\s+/).filter(Boolean));

function isCommonEnglishWord(rawLower) {
    if (!rawLower) return false;
    if (COMMON_ENGLISH_WORDS.has(rawLower)) return true;
    if (/^[a-z]-?rank$/.test(rawLower)) return true;
    if (!/^[a-z]+$/.test(rawLower) || rawLower.length < 4) return false;
    if (rawLower.endsWith('ies') && rawLower.length > 4 && COMMON_ENGLISH_WORDS.has(rawLower.slice(0, -3) + 'y')) return true;
    if (rawLower.endsWith('ves') && rawLower.length > 4) {
        const stem = rawLower.slice(0, -3);
        if (COMMON_ENGLISH_WORDS.has(stem + 'f') || COMMON_ENGLISH_WORDS.has(stem + 'fe')) return true;
    }
    if (rawLower.endsWith('men') && rawLower.length > 4 && COMMON_ENGLISH_WORDS.has(rawLower.slice(0, -3) + 'man')) return true;
    if (rawLower.endsWith('es') && rawLower.length > 4) {
        if (COMMON_ENGLISH_WORDS.has(rawLower.slice(0, -2)) || COMMON_ENGLISH_WORDS.has(rawLower.slice(0, -1))) return true;
    }
    if (rawLower.endsWith('s') && !rawLower.endsWith('ss') && COMMON_ENGLISH_WORDS.has(rawLower.slice(0, -1))) return true;
    return false;
}

function singularizeSimple(word) {
    const out = [];
    if (!word || word.length < 4 || !/^[a-z]+$/.test(word)) return out;
    if (word.endsWith('ies') && word.length > 4) out.push(word.slice(0, -3) + 'y');
    if (word.endsWith('ves') && word.length > 4) {
        out.push(word.slice(0, -3) + 'f');
        out.push(word.slice(0, -3) + 'fe');
    }
    if (word.endsWith('i') && word.length >= 6 && /(?:cub|mag|gen|alumn)i$/.test(word)) {
        out.push(word.slice(0, -1) + 'us');
    }
    if (word.endsWith('es') && word.length > 4) {
        const stem2 = word.slice(0, -2);
        if (/(?:s|sh|ch|x|z|o)$/.test(stem2)) out.push(stem2);
        out.push(word.slice(0, -1));
    }
    if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) {
        out.push(word.slice(0, -1));
    }
    return out;
}

function morphTokenMatch(a, b, minStemLen = 3) {
    if (!a || !b) return false;
    if (a === b) return true;
    if (!/^[a-z]+$/.test(a) || !/^[a-z]+$/.test(b)) return false;
    if (a.length >= 3 && b.length >= 3) {
        if ((a.endsWith('f') && b === a.slice(0, -1) + 'ves') || (a.endsWith('fe') && b === a.slice(0, -2) + 'ves')) return true;
        if ((b.endsWith('f') && a === b.slice(0, -1) + 'ves') || (b.endsWith('fe') && a === b.slice(0, -2) + 'ves')) return true;
    }
    if (a.length < minStemLen || b.length < minStemLen) return false;
    if (b === a + 's' || a === b + 's') return true;
    if ((b === a + 'es' && /(?:s|sh|ch|x|z|o)$/.test(a)) || (a === b + 'es' && /(?:s|sh|ch|x|z|o)$/.test(b))) return true;
    if (a.endsWith('y') && b === a.slice(0, -1) + 'ies') return true;
    if (b.endsWith('y') && a === b.slice(0, -1) + 'ies') return true;
    if (a.endsWith('us') && a.length >= 6 && b === a.slice(0, -2) + 'i') return true;
    if (b.endsWith('us') && b.length >= 6 && a === b.slice(0, -2) + 'i') return true;
    return false;
}

const TITLE_STOPWORDS = new Set(['the', 'of', 'and', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with']);

function allContentTokensInTitle(keyToks, titleToks) {
    if (!keyToks.length || !titleToks.length) return false;
    const content = keyToks.filter((t) => !TITLE_STOPWORDS.has(t.baseLower));
    if (content.length === 0) return false;
    return content.every((kt) => titleToks.some((tt) => morphTokenMatch(kt.baseLower, tt.baseLower, 3)));
}

const THEMATIC_STOPWORDS = new Set([
    ...['the', 'a', 'an', 'and', 'or', 'but', 'nor', 'for', 'yet', 'so', 'of', 'in', 'to', 'on', 'at', 'by', 'with', 'from', 'as',
        'into', 'onto', 'upon', 'over', 'under', 'between', 'among', 'through', 'during', 'before', 'after', 'since', 'until',
        'while', 'because', 'although', 'though', 'if', 'unless', 'than', 'that', 'this', 'these', 'those', 'who', 'whom', 'whose',
        'which', 'what', 'when', 'where', 'why', 'how', 'i', 'me', 'my', 'mine', 'we', 'us', 'our', 'ours', 'you', 'your', 'yours',
        'he', 'him', 'his', 'she', 'her', 'hers', 'it', 'its', 'they', 'them', 'their', 'theirs',
        'be', 'am', 'is', 'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
        'will', 'would', 'shall', 'should', 'may', 'might', 'can', 'could', 'must', 'not', 'no', 'yes',
        'all', 'some', 'any', 'every', 'each', 'both', 'few', 'more', 'most', 'many', 'much', 'other', 'another', 'such', 'own',
        'same', 'only', 'just', 'even', 'also', 'still', 'already', 'now', 'then', 'here', 'there', 'up', 'down', 'out', 'off',
        'away', 'back', 'again', 'very', 'too', 'well', 'about', 'around', 'near', 'along', 'across', 'within', 'without',
        'inside', 'outside', 'behind', 'beside', 'above', 'below', 'beyond', 'toward', 'towards', 'against',
        'use', 'used', 'using', 'make', 'made', 'making', 'take', 'took', 'taken', 'give', 'gave', 'given',
        'keep', 'kept', 'hold', 'held', 'come', 'came', 'go', 'went', 'gone', 'get', 'got', 'see', 'saw', 'seen',
        'know', 'knew', 'known', 'say', 'said', 'tell', 'told', 'ask', 'asked', 'seem', 'seems', 'seemed',
        'become', 'became', 'leave', 'left', 'call', 'called', 'try', 'tried', 'need', 'needed', 'feel', 'felt',
        'look', 'looked', 'want', 'wanted', 'find', 'found', 'show', 'shown', 'hear', 'heard', 'run', 'ran',
        'move', 'moved', 'live', 'lived', 'bring', 'brought', 'begin', 'began', 'begun', 'set', 'put', 'let',
        'turn', 'turned', 'start', 'started', 'work', 'worked', 'often', 'usually', 'always', 'never', 'sometimes',
        'currently', 'formerly', 'recently', 'previously', 'however', 'therefore', 'meanwhile', 'later', 'soon',
        'earlier', 'once', 'twice', 'first', 'second', 'third', 'last', 'next', 'new', 'old', 'great', 'small', 'large',
        'appearance', 'personality', 'background', 'abilities', 'status', 'classification', 'clearance', 'notes', 'note',
        'role', 'location', 'place', 'city', 'person', 'people', 'character', 'entry', 'record', 'unknown', 'origin', 'origins',
        'kind', 'friendly', 'brown', 'hair', 'eye', 'eyes', 'tall', 'short', 'standard', 'average', 'normal', 'typical',
        'ordinary', 'various', 'several', 'certain', 'general', 'local', 'regional', 'provincial', 'municipal', 'central',
        'active', 'common', 'template', 'member', 'group', 'form', 'type', 'sort', 'case', 'fact', 'point', 'side', 'end',
        'way', 'part', 'number', 'area', 'time', 'year', 'years', 'day', 'days', 'one', 'two', 'three', 'four', 'five',
        'он', 'она', 'они', 'оно', 'это', 'как', 'для', 'что', 'или', 'при', 'был', 'была', 'были', 'город', 'человек',
        'место', 'люди', 'персонаж', 'также', 'его', 'её', 'их', 'где', 'когда', 'который', 'которая', 'которые', 'из', 'под', 'над',
    ],
]);

const COSMETIC_FIELD_RE =
    /^(?:[\-*•]\s*)?(?:appearance|personality|age|gender|height|weight|build|hair|eyes?|status|classification|clearance|common\s+template)\s*[:\-—–]\s*/iu;

const GENERIC_FIELD_LABEL_RE =
    /^(?:[\-*•]\s*)?(?:appearance|personality|background|abilities|status|classification|clearance|notes?|role|location|occupation|age|gender|species|race|faction|affiliation|summary|description|overview|history|equipment|inventory|skills?|traits?|powers?|weaknesses?|relationships?|allies|enemies|goals?|motivation|secrets?|quotes?|trivia|common\s+template)\s*[:\-—–]\s*/iu;

const KINSHIP_OR_THIRD_PARTY_RE =
    /(?:^|[\s,;(])(?:her|his|their|its|my|our|your|[\p{L}\p{N}_]+['’]s)\s+(?:brother|sister|father|mother|parent|cousin|uncle|aunt|son|daughter|child|friend|rival|mentor|master|servant|partner|husband|wife|ally|enemy|lord|king|queen|captain|guard|apprentice|twin|sibling|nephew|niece|lieutenant|aide|companion)\s*$/iu;

const DIFFERENTIATION_RE =
    /\b(?:different\s+(?:person|entity|being|individual|man|woman|creature|thing)\s+from|not\s+to\s+be\s+confused\s+with|unrelated\s+to|distinct\s+from|separate\s+from|no\s+relation\s+to)\b/i;

function safeString(value) {
    return typeof value === 'string' ? value : '';
}

function normalizeKeysArray(rawKeys) {
    if (typeof rawKeys === 'string') {
        const trimmed = rawKeys.trim();
        return trimmed ? [trimmed] : [];
    }
    if (!Array.isArray(rawKeys)) return [];
    const out = [];
    for (const item of rawKeys) {
        if (typeof item === 'string') {
            const trimmed = item.trim();
            if (trimmed) out.push(trimmed);
        }
    }
    return out;
}

function canonicalSortedKeys(rawKeys) {
    const arr = [...new Set(normalizeKeysArray(rawKeys))];
    arr.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return arr;
}

export function localNodeFingerprint(entry) {
    return promptHash(
        canonical([
            safeString(entry?.content),
            safeString(entry?.comment),
            canonicalSortedKeys(entry?.key),
            canonicalSortedKeys(entry?.keysecondary),
        ]),
    );
}

function decodeHtmlEntities(text) {
    return text.replace(/&(nbsp|amp|apos|quot|ndash|mdash|lt|gt|#39|#x27);/gi, (_, ent) => {
        switch (ent.toLowerCase()) {
            case 'nbsp': return ' ';
            case 'amp': return '&';
            case 'apos':
            case '#39':
            case '#x27': return "'";
            case 'quot': return '"';
            case 'ndash':
            case 'mdash': return '-';
            case 'lt': return '<';
            case 'gt': return '>';
            default: return ' ';
        }
    });
}

function foldLatinDiacritics(str) {
    if (!str || !/[^\x00-\x7F]/.test(str)) return str;
    return str.replace(/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]+/g, (seg) =>
        seg.normalize('NFD').replace(/[\u0300-\u036f]/g, ''),
    );
}

function normalizeUnicodeBase(text) {
    if (!text) return '';
    return String(text)
        .normalize('NFKC')
        .replace(/\u00AD/g, '')
        .replace(/[\u2018\u2019\u02BC\u201B`]/g, "'")
        .replace(/(?<=\p{Ll})\u2014(?=\p{Ll})/gu, ' ')
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000\t]/g, ' ');
}

function cleanDocumentText(rawText) {
    if (!rawText || typeof rawText !== 'string') return '';
    let text = normalizeUnicodeBase(rawText);

    // Mask SillyTavern macros {{...}} with a structural break sentinel so words across macros never merge
    text = text.replace(/\{\{[\s\S]*?\}\}/g, ` ${BREAK_SENTINEL} `);

    text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|www\.|\/|#)[^)]*\)/gi, '$1');

    text = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ` ${BREAK_SENTINEL} `);

    text = text.replace(/<\s*br\s*\/?\s*>/gi, `\n`);
    text = text.replace(/<\s*\/?\s*(?:p|div|li|ul|ol|tr|td|th|h[1-6]|blockquote|hr|section|article|header|footer|pre|table)\b[^>]*>/gi, `\n`);

    text = text.replace(/<\s*\/?\s*(?:b|strong|i|em|u|s|span|small|mark|sup|sub|a|code|font|ins|del|abbr|cite|q)\b[^>]*>/gi, '');

    text = text.replace(/<\s*(?:script|style)\b[^>]*>[\s\S]*?<\s*\/\s*(?:script|style)\s*>/gi, ` ${BREAK_SENTINEL} `);
    text = text.replace(/<[^>]+>/g, ` ${BREAK_SENTINEL} `);

    text = decodeHtmlEntities(text);
    text = text
        .replace(/[\u2018\u2019\u02BC\u201B]/g, "'")
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/\u00A0/g, ' ');

    text = text.replace(/\\(['"\-*_])/g, '$1');

    text = text.replace(/\*\*/g, '');
    text = text.replace(/~~/g, '');
    text = text.replace(/(^|[^\p{L}\p{N}_])__(?=[\p{L}\p{N}])/gu, '$1');
    text = text.replace(/(?<=[\p{L}\p{N}])__(?=$|[^\p{L}\p{N}_])/gu, '');
    text = text.replace(/(^|[^\p{L}\p{N}_])[_*](?=[\p{L}\p{N}])/gu, '$1');
    text = text.replace(/(?<=[\p{L}\p{N}])[_*](?=$|[^\p{L}\p{N}_])/gu, '');

    return text;
}

function normalizeAliasDisplay(raw) {
    return normalizeUnicodeBase(decodeHtmlEntities(String(raw || '')))
        .replace(/\s+/g, ' ')
        .trim();
}

const TOKEN_RE =
    /(?:[\p{L}]\.){2,}[\p{L}]?|(?:Dr|St|Mr|Mrs|Ms|Prof|Sgt|Capt|Cmdr|Lt|Maj|Col|Gen|Rev|Adm|Sr|Jr|Det|Insp|Supt|Cpl|Pvt|Ens|Gov|Sen|Rep|Pres|Sec|Amb|Hon|Fr|Br|Msgr|Dept|No|Mt|Ft)\.|(?<=^|[\s(])[\p{L}]\.(?=\s+[\p{Lu}])|#?[\p{L}\p{N}_]+(?:['-][\p{L}\p{N}_]+)*(?:'s|'|\+{2}|#)?/gu;

function tokenizeText(text) {
    const tokens = [];
    if (!text) return tokens;
    let sentIdx = 0;
    let prevEnd = 0;
    let prevWasNonBreakingAbbr = false;

    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(text)) !== null) {
        const raw = m[0];
        const start = m.index;
        const end = start + raw.length;
        const gap = text.slice(prevEnd, start);

        if (tokens.length > 0) {
            const hasHardBreak =
                gap.includes('\n') ||
                gap.includes(BREAK_SENTINEL) ||
                /[!?]/.test(gap) ||
                (/\./.test(gap) && !prevWasNonBreakingAbbr);
            if (hasHardBreak) sentIdx++;
        }

        const isDottedAcronym = /^(?:[\p{L}]\.){2,}[\p{L}]?$/u.test(raw);
        const isInitial = !isDottedAcronym && /^[\p{L}]\.$/u.test(raw);
        const isTitleAbbr =
            !isDottedAcronym &&
            !isInitial &&
            raw.endsWith('.') &&
            TITLE_ABBRS.has(raw.slice(0, -1).toLowerCase());

        let baseRaw = raw;
        let isPossessive = false;
        if (!isDottedAcronym && !isTitleAbbr && !isInitial) {
            if (raw.length > 2 && /'s$/i.test(raw)) {
                baseRaw = raw.slice(0, -2);
                isPossessive = true;
            } else if (raw.length > 2 && /s'$/i.test(raw)) {
                baseRaw = raw.slice(0, -1);
                isPossessive = true;
            }
        }

        const lower = foldLatinDiacritics(raw).toLocaleLowerCase();
        const baseLower = foldLatinDiacritics(baseRaw).toLocaleLowerCase();
        const lettersOnly = baseRaw.replace(/[^\p{L}]/gu, '');
        const hasUpper = lettersOnly.length > 0 && lettersOnly !== lettersOnly.toLocaleLowerCase();
        const isAllUpper =
            lettersOnly.length >= 2 &&
            lettersOnly === lettersOnly.toLocaleUpperCase() &&
            lettersOnly !== lettersOnly.toLocaleLowerCase();
        const isTitleCase =
            lettersOnly.length > 0 &&
            lettersOnly[0] === lettersOnly[0].toLocaleUpperCase() &&
            lettersOnly[0] !== lettersOnly[0].toLocaleLowerCase() &&
            !isAllUpper;

        const isCleanSpaceGap = tokens.length > 0 && /^[ ]+$/.test(gap);

        tokens.push({
            raw,
            lower,
            baseRaw,
            baseLower,
            start,
            end,
            sentIdx,
            gapBefore: gap,
            isCleanSpaceGap,
            isDottedAcronym,
            isTitleAbbr,
            isInitial,
            isPossessive,
            hasUpper,
            isAllUpper,
            isTitleCase,
            isSentenceStart:
                tokens.length === 0 ||
                tokens[tokens.length - 1].sentIdx !== sentIdx,
        });

        prevEnd = end;
        prevWasNonBreakingAbbr = isTitleAbbr || isInitial;
    }

    for (let i = 0; i < tokens.length; i++) {
        const nextStart = i + 1 < tokens.length ? tokens[i + 1].start : text.length;
        tokens[i].gapAfter = text.slice(tokens[i].end, nextStart);
    }

    return tokens;
}

function tokenizeAliasString(aliasText) {
    const cleaned = normalizeAliasDisplay(aliasText);
    if (!cleaned) return [];
    const toks = tokenizeText(cleaned);
    for (let i = 1; i < toks.length; i++) {
        if (toks[i].sentIdx !== 0 || !toks[i].isCleanSpaceGap) return [];
    }
    return toks;
}

function isRegexTrigger(str) {
    return /^\/.+\/[a-z]*$/i.test(str);
}

function isPurelyNumeric(str) {
    return /^\d+(?:[.,:\s-]\d+)*$/.test(str);
}

function isMacroOnly(str) {
    return /^\{\{[\s\S]*\}\}$/.test(str);
}

function cleanStructuralTitle(rawComment) {
    const base = normalizeAliasDisplay(rawComment);
    if (!base) return '';
    let cleaned = base.replace(STRUCTURAL_PREFIX_RE, '').replace(STRUCTURAL_SUFFIX_RE, '').trim();
    const withoutParen = cleaned.replace(/\s*\((?!\s*(?:a\.?k\.?a\.?|also\s+known\s+as|alias)\b)[^)\n]{2,64}\)\s*$/iu, '').trim();
    if (withoutParen.length >= 2) cleaned = withoutParen;
    if (!cleaned) cleaned = base;
    return cleaned;
}

function extractStructuralTitleVariants(rawComment, cleanedTitle) {
    const variants = [];
    const seen = new Set();
    let colonLhsLower = '';
    const push = (str, baseConf, extra = {}) => {
        const norm = normalizeAliasDisplay(str);
        if (!norm || norm.length < 2) return;
        const key = foldLatinDiacritics(norm).toLocaleLowerCase();
        if (key === foldLatinDiacritics(cleanedTitle).toLocaleLowerCase() || seen.has(key)) return;
        seen.add(key);
        variants.push({ text: norm, baseConf, ...extra });
    };

    const baseNoParen = normalizeAliasDisplay(rawComment)
        .replace(/\s*\((?!\s*(?:a\.?k\.?a\.?|also\s+known\s+as|alias)\b)[^)\n]{2,64}\)\s*$/iu, '')
        .trim();

    const colonIdx = baseNoParen.indexOf(':');
    if (colonIdx > 0 && colonIdx < baseNoParen.length - 2) {
        const lhs = baseNoParen.slice(0, colonIdx).trim();
        const rhsRaw = baseNoParen.slice(colonIdx + 1).trim();
        const rhs = rhsRaw.replace(/^['"“”‘’]+|['"“”‘’]+$/g, '').trim();
        const lhsToks = tokenizeAliasString(lhs);
        const rhsToks = tokenizeAliasString(rhs);
        const rhsLower = rhsToks.map((t) => t.lower).join(' ');
        if (
            lhsToks.length >= 1 &&
            lhsToks.length <= 5 &&
            rhsToks.length >= 1 &&
            rhsToks.length <= 6 &&
            !GENERIC_COLON_RHS.has(rhsLower)
        ) {
            colonLhsLower = lhsToks.map((t) => t.lower).join(' ');
            if (!(rhsToks.length === 1 && isCommonEnglishWord(rhsToks[0].lower) && !rhsRaw.startsWith("'") && !rhsRaw.startsWith('"'))) {
                const rhsAllCommon = rhsToks.every((t) => isCommonEnglishWord(t.lower));
                push(rhs, 0.89, {
                    source: 'title',
                    requireCapInText: rhsToks.length >= 2 && rhsAllCommon,
                });
                const rhsDequoted = rhs.replace(/(^|\s)'\s*([^'\n]{2,36}?)\s*'(?=\s|$)/g, '$1$2').replace(/\s+/g, ' ').trim();
                if (rhsDequoted !== rhs) {
                    push(rhsDequoted, 0.87, { source: 'title' });
                }
            }
        }
    }

    const dequoted = cleanedTitle.replace(/(^|\s)'\s*([^'\n]{2,36}?)\s*'(?=\s|$)/g, '$1$2').replace(/\s+/g, ' ').trim();
    if (dequoted !== cleanedTitle) {
        push(dequoted, 0.88, { source: 'title' });
        const nickTail = cleanedTitle.match(/'\s*([^'\n]{2,32}?)\s*'\s+([\p{Lu}][\p{L}'’-]{1,24})$/u);
        if (nickTail) {
            push(`${nickTail[1]} ${nickTail[2]}`, 0.86, { source: 'derived' });
        }
    }

    const regnalMatch = cleanedTitle.match(/^(.+?)\s+(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)$/);
    if (regnalMatch) {
        const withoutNumeral = regnalMatch[1].trim();
        const toks = tokenizeAliasString(withoutNumeral);
        if (toks.length >= 2) {
            push(withoutNumeral, 0.88, { source: 'title' });
        }
    }

    return { variants, colonLhsLower };
}

function splitAliasListSegment(segment) {
    if (!segment) return [];
    let work = segment.trim();
    let cutIdx = -1;
    for (let i = 0; i < work.length; i++) {
        if (work[i] === '.') {
            const nextCh = work[i + 1] || '';
            const isEndOrSpace = nextCh === '' || /\s/.test(nextCh);
            if (!isEndOrSpace) continue;
            const before = work.slice(0, i + 1);
            if (/(?:^|[\s,;|/(])(?:[\p{L}]\.){2,}[\p{L}]?\.$/u.test(before)) continue;
            const abbrMatch = before.match(/(?:^|[\s,;|/(])([\p{L}]{2,4})\.$/u);
            if (abbrMatch && TITLE_ABBRS.has(abbrMatch[1].toLowerCase())) continue;
            cutIdx = i;
            break;
        }
    }
    if (cutIdx >= 0) work = work.slice(0, cutIdx).trim();

    const parts = work.split(/\s*(?:[,;|]|\/(?=\s)|(?<=\s)\/)\s*/);
    const out = [];
    for (let part of parts) {
        part = part.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
        if (!part) continue;
        if (/^[A-Za-z][A-Za-z\s]{0,20}:\s*/.test(part)) break;
        const andMatch = part.match(/^(.+?)\s+and\s+(.+?)$/i);
        if (andMatch) {
            const left = andMatch[1].trim();
            const right = andMatch[2].trim();
            const lw = left.split(/\s+/).length;
            const rw = right.split(/\s+/).length;
            if (lw <= 4 && rw <= 4 && !/\b(?:is|was|are|were|has|have|had|owns|guards|lives|works)\b/i.test(part)) {
                out.push(left, right);
                continue;
            }
        }
        out.push(part);
    }
    return out.filter((item) => item.length >= 2 && item.length <= 80 && item.split(/\s+/).length <= 7);
}

function extractExplicitAliases(cleanedText, selfIdentityTokensLower) {
    const found = [];
    const maskedSpans = [];
    if (!cleanedText) return { found, maskedSpans };

    const fieldRe =
        /(?:^|\n|[.!?]\s+)(?:[\-*•]\s*)?(?:alias(?:es)?|a\.?k\.?a\.?|also\s+known\s+as|псевдоним\w*|также\s+извест\w*\s+как)\s*[:=\-—–]\s*([^\n]+)/giu;
    let m;
    while ((m = fieldRe.exec(cleanedText)) !== null) {
        const fullStart = m.index;
        const fullEnd = m.index + m[0].length;
        const rhs = m[1];
        const items = splitAliasListSegment(rhs);
        if (items.length > 0) {
            for (const item of items) found.push(item);
            const leadOffset = m[0].search(/(?:[\-*•]\s*)?(?:alias(?:es)?|a\.?k\.?a\.?|also\s+known\s+as|псевдоним|также)/iu);
            maskedSpans.push([fullStart + Math.max(0, leadOffset), fullEnd]);
        }
    }

    const subjectMatchesSelf = (beforeText) => {
        const clause = beforeText.slice(Math.max(0, beforeText.lastIndexOf('\n') + 1));
        const lastSent = clause.slice(Math.max(0, Math.max(clause.lastIndexOf('.'), clause.lastIndexOf('!'), clause.lastIndexOf('?')) + 1)).trim();
        if (!lastSent) return false;
        if (KINSHIP_OR_THIRD_PARTY_RE.test(lastSent)) return false;
        const lowerClause = lastSent.toLocaleLowerCase();
        for (const selfKey of selfIdentityTokensLower) {
            if (!selfKey || selfKey.length < 2) continue;
            if (lowerClause === selfKey || lowerClause.endsWith(' ' + selfKey) || lowerClause.endsWith('"' + selfKey)) {
                return true;
            }
        }
        if (/^(?:he|she|they|it)$/i.test(lowerClause)) return true;
        return false;
    };

    const parenRe = /\(\s*(?:a\.?k\.?a\.?|also\s+known\s+as|alias(?:es)?)\s*[:\-—–]?\s*([^)\n]+)\)/giu;
    while ((m = parenRe.exec(cleanedText)) !== null) {
        const before = cleanedText.slice(Math.max(0, m.index - 120), m.index).trimEnd();
        if (!subjectMatchesSelf(before)) continue;
        const items = splitAliasListSegment(m[1]);
        if (items.length > 0) {
            for (const item of items) found.push(item);
            maskedSpans.push([m.index, m.index + m[0].length]);
        }
    }

    const apposRe = /(?:,\s*|\s+)(?:also\s+known\s+as|a\.?k\.?a\.?)\s+([^,\n.;!?()]+)/giu;
    while ((m = apposRe.exec(cleanedText)) !== null) {
        if (maskedSpans.some(([s, e]) => m.index >= s && m.index < e)) continue;
        const before = cleanedText.slice(Math.max(0, m.index - 120), m.index).trimEnd();
        if (!subjectMatchesSelf(before)) continue;
        let rhs = m[1].trim();
        const verbCut = rhs.search(/\s+(?:is|was|are|were|has|have|had|owns|guards|lives|works|met|spoke|traveled|arrived|left|wields|serves|rules)\b/i);
        if (verbCut > 0) rhs = rhs.slice(0, verbCut).trim();
        const items = splitAliasListSegment(rhs);
        if (items.length > 0) {
            for (const item of items) found.push(item);
            const endPos = m.index + m[0].length;
            maskedSpans.push([m.index, verbCut > 0 ? m.index + m[0].indexOf(m[1]) + verbCut : endPos]);
        }
    }

    return { found, maskedSpans };
}

function classifyPrimaryKey(keyRaw, tokens, cleanedTitleLower, titleVariantLowers, cleanedTitleToks, colonLhsLower, colonLhsCounts) {
    if (tokens.length === 0) return { reject: true, requireCapInText: false, inOwnTitle: false };
    const normKey = tokens.map((t) => t.lower).join(' ');
    const inOwnTitle =
        normKey === cleanedTitleLower ||
        titleVariantLowers.has(normKey) ||
        allContentTokensInTitle(tokens, cleanedTitleToks);

    if (colonLhsLower && normKey !== cleanedTitleLower && !titleVariantLowers.has(normKey)) {
        const lhsToks = tokenizeAliasString(colonLhsLower);
        const matchesColonLhs =
            normKey === colonLhsLower ||
            (lhsToks.length === tokens.length &&
                lhsToks.every((lt, idx) => morphTokenMatch(lt.baseLower, tokens[idx].baseLower, 3)));
        if (
            matchesColonLhs &&
            ((colonLhsCounts?.get(colonLhsLower) || 0) >= 2 || lhsToks.every((lt) => isCommonEnglishWord(lt.lower)))
        ) {
            return { reject: true, requireCapInText: false, inOwnTitle: false };
        }
    }

    if (normKey === cleanedTitleLower || titleVariantLowers.has(normKey)) {
        return { reject: false, requireCapInText: false, inOwnTitle: true };
    }
    if (tokens.some((t) => t.isDottedAcronym || /\d/.test(t.raw))) {
        return { reject: false, requireCapInText: false, inOwnTitle };
    }
    if (tokens.length === 1) {
        const tok = tokens[0];
        if (GENERIC_TRIGGER_HEADS.has(tok.lower)) return { reject: true, requireCapInText: false, inOwnTitle: false };
        if (!tok.hasUpper && isCommonEnglishWord(tok.lower)) {
            if (INSTITUTIONAL_PROPER_HEADS.has(tok.lower)) {
                return { reject: false, requireCapInText: true, inOwnTitle };
            }
            return { reject: true, requireCapInText: false, inOwnTitle: false };
        }
        return { reject: false, requireCapInText: false, inOwnTitle };
    }
    const firstLower = tokens[0].lower;
    const lastLower = tokens[tokens.length - 1].lower;
    if (NON_ENTITY_EDGE_PREPS.has(firstLower) || NON_ENTITY_EDGE_PREPS.has(lastLower)) {
        return { reject: true, requireCapInText: false, inOwnTitle: false };
    }
    const hasOfEpithet =
        tokens.length >= 3 &&
        tokens.some((t, idx) => idx > 0 && idx < tokens.length - 1 && t.lower === 'of') &&
        !GENERIC_TRIGGER_HEADS.has(lastLower);
    if (hasOfEpithet) return { reject: false, requireCapInText: false, inOwnTitle };

    const allCommon = tokens.every((t) => isCommonEnglishWord(t.lower));
    if (allCommon && GENERIC_TRIGGER_HEADS.has(lastLower)) {
        return { reject: true, requireCapInText: false, inOwnTitle: false };
    }

    const anyUpper = tokens.some((t) => t.hasUpper);
    if (!anyUpper && allCommon) {
        if (inOwnTitle) {
            return { reject: false, requireCapInText: false, inOwnTitle: true };
        }
        if (tokens.length === 2) {
            return { reject: false, requireCapInText: true, inOwnTitle: false };
        }
        return { reject: true, requireCapInText: false, inOwnTitle: false };
    }

    return { reject: false, requireCapInText: false, inOwnTitle };
}

function normalizeThematicWord(rawLower) {
    let w = rawLower.replace(/'s$|'$/g, '');
    if (w.length < 3 || /^\d+$/.test(w)) return '';
    if (THEMATIC_STOPWORDS.has(w)) return '';

    if (/^[a-z]+$/.test(w)) {
        if (w.length > 4 && w.endsWith('ies')) {
            w = w.slice(0, -3) + 'y';
        } else if (w.length > 4 && w.endsWith('ied')) {
            w = w.slice(0, -3) + 'y';
        } else if (w.length > 5 && /(?:ches|shes|xes|zes|sses)$/.test(w)) {
            w = w.slice(0, -2);
        } else if (w.length > 4 && w.endsWith('es') && /(?:ces|ges|ses|zes|les|res|ves|tes|des|kes|pes|mes|nes)$/.test(w)) {
            w = w.slice(0, -1);
        } else if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is|os|as)$/.test(w)) {
            w = w.slice(0, -1);
        }

        if (w.length > 5 && w.endsWith('ing')) {
            let stem = w.slice(0, -3);
            if (/([bcdfghjklmnpqrstvwxz])\1$/.test(stem) && !/(?:ll|ss|zz)$/.test(stem)) {
                stem = stem.slice(0, -1);
            } else if (/(?:at|bl|iz|fractur|oscillat|destabiliz|corrod|collaps|caus|seep|amplif)$/.test(stem)) {
                stem = stem + 'e';
            }
            if (stem.length >= 3) w = stem;
        } else if (w.length > 5 && w.endsWith('ed')) {
            let stem = w.slice(0, -2);
            if (/([bcdfghjklmnpqrstvwxz])\1$/.test(stem) && !/(?:ll|ss|zz)$/.test(stem)) {
                stem = stem.slice(0, -1);
            } else if (/(?:at|bl|iz|fractur|oscillat|destabiliz|corrod|collaps|caus|designat|eliminat|superconduct)$/.test(stem)) {
                stem = stem + 'e';
            } else if (stem.endsWith('i')) {
                stem = stem.slice(0, -1) + 'y';
            }
            if (stem.length >= 3) w = stem;
        }
    }

    if (w.length < 3 || THEMATIC_STOPWORDS.has(w)) return '';
    return w;
}

function validateCommonWordOccurrence(tokens, idx, fullText, ownerEntries) {
    const tok = tokens[idx];
    const lower = tok.baseLower;

    if (!tok.hasUpper) {
        return false;
    }

    if (!tok.isSentenceStart) {
        const prev = idx > 0 ? tokens[idx - 1] : null;
        if (MONTHS_AND_DAYS.has(lower) && prev && prev.sentIdx === tok.sentIdx && TEMPORAL_PREPS.has(prev.lower)) {
            return false;
        }
        return true;
    }

    const next1 = idx + 1 < tokens.length && tokens[idx + 1].sentIdx === tok.sentIdx ? tokens[idx + 1] : null;
    const next2 = idx + 2 < tokens.length && tokens[idx + 2].sentIdx === tok.sentIdx ? tokens[idx + 2] : null;
    const next3 = idx + 3 < tokens.length && tokens[idx + 3].sentIdx === tok.sentIdx ? tokens[idx + 3] : null;

    if (tok.isPossessive) return true;

    if (/^\s*,/.test(tok.gapAfter || '')) {
        return true;
    }

    if (MODALS.has(lower)) {
        if (next1 && QUESTION_PRONOUNS.has(next1.lower)) return false;
        let sEnd = idx;
        while (sEnd + 1 < tokens.length && tokens[sEnd + 1].sentIdx === tok.sentIdx) sEnd++;
        if ((tokens[sEnd].gapAfter || '').includes('?')) return false;
    }

    if (IMPERATIVE_HOMOGRAPHS.has(lower) && next1 && OBJECT_DETERMINERS.has(next1.lower)) {
        return false;
    }

    if (next1 && PREPOSITIONS.has(next1.lower)) {
        return false;
    }

    if (next1 && !next1.hasUpper && COMPOUND_HEAD_NOUNS.has(next1.lower)) {
        const isVerbHere =
            AGENTIVE_VERBS.has(next1.lower) &&
            (!next2 || OBJECT_DETERMINERS.has(next2.lower) || PREPOSITIONS.has(next2.lower) || next2.hasUpper);
        if (!isVerbHere) return false;
    }

    if (next1 && AGENTIVE_VERBS.has(next1.lower)) {
        return true;
    }

    if (next1 && MODALS.has(next1.lower) && next2 && AGENTIVE_VERBS.has(next2.lower)) {
        return true;
    }

    if (
        next1 &&
        (next1.lower === 'did' || next1.lower === 'does' || next1.lower === 'do' || MODALS.has(next1.lower)) &&
        next2 &&
        next2.lower === 'not' &&
        next3 &&
        AGENTIVE_VERBS.has(next3.lower)
    ) {
        return true;
    }

    if (next1 && (next1.lower === 'is' || next1.lower === 'was')) {
        for (let k = idx + 2; k < Math.min(tokens.length, idx + 6); k++) {
            if (tokens[k].sentIdx !== tok.sentIdx) break;
            if (PERSON_ROLE_NOUNS.has(tokens[k].lower)) return true;
        }
        return false;
    }

    return false;
}

function clamp01(val) {
    if (!Number.isFinite(val)) return 0;
    return Math.max(0, Math.min(1, val));
}

function isInsideSpans(start, end, spans) {
    for (let i = 0; i < spans.length; i++) {
        if (start >= spans[i][0] && end <= spans[i][1]) return true;
    }
    return false;
}

function maybeYield(lastYieldRef) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastYieldRef.ts >= 16) {
        lastYieldRef.ts = now;
        return new Promise((resolve) => setTimeout(resolve, 0));
    }
    return null;
}

export async function buildLocalGraphEngine(books, preferences = {}, helpers) {
    const { graphNodeId, graphEdgeId, legacyNodeFingerprint, legacyCategory } = helpers;
    const yieldState = { ts: typeof performance !== 'undefined' ? performance.now() : Date.now() };

    if (!books || typeof books !== 'object') {
        return { nodes: [], edges: [] };
    }

    const nodes = [];
    const internalNodes = [];
    const byId = new Map();
    const internalById = new Map();

    for (const [book, data] of Object.entries(books)) {
        if (!data || typeof data !== 'object') continue;
        const rawEntriesObj = data.entries;
        if (!rawEntriesObj || typeof rawEntriesObj !== 'object') continue;

        const rawList = Array.isArray(rawEntriesObj) ? rawEntriesObj : Object.values(rawEntriesObj);
        const validEntries = [];
        const seenUidsInBook = new Set();

        for (const entry of rawList) {
            if (!entry || typeof entry !== 'object') continue;
            if (entry.uid === undefined || entry.uid === null || String(entry.uid).trim() === '') continue;
            const uidStr = String(entry.uid);
            if (seenUidsInBook.has(uidStr)) continue;
            seenUidsInBook.add(uidStr);
            validEntries.push(entry);
        }

        validEntries.sort((a, b) => (Number(a.displayIndex ?? a.uid) || 0) - (Number(b.displayIndex ?? b.uid) || 0));

        for (const entry of validEntries) {
            const id = graphNodeId(book, entry.uid);
            const rawComment = safeString(entry.comment);
            const rawContent = safeString(entry.content);
            const primaryKeys = normalizeKeysArray(entry.key);
            const secondaryKeys = normalizeKeysArray(entry.keysecondary);

            const publicAliases = [rawComment, ...primaryKeys, ...secondaryKeys].filter(
                (v) => typeof v === 'string' && v.length >= 3 && !v.startsWith('/'),
            );
            const legacyAliasPattern =
                /(?:also known as|aliases?|aka|также извест\w* как|псевдоним\w*)\s*[:—-]?\s*([^\n.;]+)/giu;
            for (const match of rawContent.matchAll(legacyAliasPattern)) {
                publicAliases.push(...match[1].split(/[,;|]/).map((v) => v.trim()).filter(Boolean));
            }

            const safeEntryForLegacy = {
                ...entry,
                comment: rawComment,
                content: rawContent,
            };

            const node = {
                id,
                book,
                uid: entry.uid,
                name: rawComment || '#' + entry.uid,
                content: rawContent,
                aliases: [...new Set(publicAliases)],
                category: preferences.categories?.[id] || legacyCategory(safeEntryForLegacy),
                fingerprint: legacyNodeFingerprint(entry),
                entry,
            };

            nodes.push(node);
            byId.set(id, node);

            const cleanedText = cleanDocumentText(rawContent);
            const cleanedTitle = cleanStructuralTitle(rawComment);
            const tokens = tokenizeText(cleanedText);

            const inode = {
                id,
                node,
                rawComment,
                cleanedTitle,
                cleanedText,
                tokens,
                primaryKeys,
                localFp: localNodeFingerprint(entry),
                legacyFp: node.fingerprint,
                maskedSpans: [],
                selfAliasKeys: new Set(),
                contextTermCounts: new Map(),
                matchedMentionTokenRanges: [],
            };
            internalNodes.push(inode);
            internalById.set(id, inode);
        }
    }

    const canonicalNodes = [...internalNodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const N = canonicalNodes.length;

    const aliasMap = new Map();
    const patternMeta = new Map();

    const displayRank = (str) => {
        const letters = str.replace(/[^\p{L}]/gu, '');
        if (!letters) return 3;
        const isTitle = letters[0] === letters[0].toLocaleUpperCase() && letters !== letters.toLocaleUpperCase();
        if (isTitle) return 0;
        if (letters === letters.toLocaleUpperCase()) return 1;
        return 2;
    };

    const registerAlias = (nodeId, rawSurface, meta) => {
        const toks = tokenizeAliasString(rawSurface);
        if (toks.length === 0 || toks.length > 8) return;
        const display = normalizeAliasDisplay(rawSurface);
        if (display.length > 100) return;
        if (toks.length === 1 && toks[0].raw.length < 2) return;

        const normTokens = toks.map((t) => t.lower);
        const normKey = normTokens.join(' ');
        if (!normKey) return;

        if (!patternMeta.has(normKey)) {
            patternMeta.set(normKey, {
                normKey,
                tokens: normTokens,
                tokenCount: normTokens.length,
                charLen: normKey.length,
            });
        }
        if (!aliasMap.has(normKey)) aliasMap.set(normKey, new Map());
        const owners = aliasMap.get(normKey);

        const isSingleToken = toks.length === 1;
        const isAllUpperAcronym =
            isSingleToken &&
            !toks[0].isDottedAcronym &&
            toks[0].isAllUpper &&
            toks[0].raw.length >= 2 &&
            toks[0].raw.length <= 6 &&
            /^[\p{L}]+$/u.test(toks[0].raw);
        const isCommonSingle =
            isSingleToken &&
            !toks[0].isDottedAcronym &&
            !isAllUpperAcronym &&
            isCommonEnglishWord(toks[0].lower);

        const existing = owners.get(nodeId);
        if (existing) {
            existing.sources.add(meta.source);
            existing.rawForms.add(display);
            if (
                meta.baseConf > existing.baseConf ||
                (meta.baseConf === existing.baseConf &&
                    (displayRank(display) < displayRank(existing.bestDisplay) ||
                        (displayRank(display) === displayRank(existing.bestDisplay) && display < existing.bestDisplay)))
            ) {
                existing.baseConf = meta.baseConf;
                existing.bestDisplay = display;
            }
            if (meta.source === 'title' && meta.formQuality === 'literal') existing.hasExactTitle = true;
            if (meta.source === 'explicit') existing.hasExplicit = true;
            if (meta.formQuality === 'literal') existing.hasLiteralForm = true;
            if (meta.inOwnTitle) existing.inOwnTitle = true;
            if (!meta.isShortenedTitleTrigger) existing.onlyShortenedTrigger = false;
            if (!meta.isDerivedArticleless) existing.onlyDerivedArticleless = false;
            if (!meta.requireCapInText) existing.requireCapInText = false;
            if (!meta.isSurnameTrigger) existing.isSurnameTrigger = false;
            if (isAllUpperAcronym) existing.hasAllUpperAcronym = true;
            if (!isAllUpperAcronym) existing.hasNonAcronymForm = true;
            if (isCommonSingle) existing.isCommonSingle = true;
        } else {
            owners.set(nodeId, {
                nodeId,
                sources: new Set([meta.source]),
                rawForms: new Set([display]),
                bestDisplay: display,
                baseConf: meta.baseConf,
                hasExactTitle: meta.source === 'title' && meta.formQuality === 'literal',
                hasExplicit: meta.source === 'explicit',
                hasLiteralForm: meta.formQuality === 'literal',
                inOwnTitle: !!(meta.inOwnTitle || meta.source === 'title'),
                onlyShortenedTrigger: !!meta.isShortenedTitleTrigger,
                onlyDerivedArticleless: !!meta.isDerivedArticleless,
                requireCapInText: !!meta.requireCapInText,
                isSurnameTrigger: !!meta.isSurnameTrigger,
                hasAllUpperAcronym: isAllUpperAcronym,
                hasNonAcronymForm: !isAllUpperAcronym,
                isCommonSingle,
                isHyphenVariant: meta.formQuality === 'variant',
            });
        }

        internalById.get(nodeId).selfAliasKeys.add(normKey);

        if (meta.formQuality === 'literal' && /[\p{L}]-[\p{L}]/u.test(display)) {
            const spaced = display.replace(/([\p{L}])-([\p{L}])/gu, '$1 $2');
            if (spaced !== display) {
                registerAlias(nodeId, spaced, {
                    ...meta,
                    formQuality: 'variant',
                    baseConf: Math.max(0.65, meta.baseConf - 0.06),
                });
            }
        }
    };

    const colonLhsCounts = new Map();
    const preTitleMeta = new Map();
    for (let i = 0; i < canonicalNodes.length; i++) {
        const inode = canonicalNodes[i];
        const meta = extractStructuralTitleVariants(inode.rawComment, inode.cleanedTitle);
        preTitleMeta.set(inode.id, meta);
        if (meta.colonLhsLower) {
            colonLhsCounts.set(meta.colonLhsLower, (colonLhsCounts.get(meta.colonLhsLower) || 0) + 1);
        }
    }

    for (let i = 0; i < canonicalNodes.length; i++) {
        const inode = canonicalNodes[i];
        const cleanedTitle = inode.cleanedTitle;
        const cleanedTitleToks = tokenizeAliasString(cleanedTitle);
        const cleanedTitleLower = cleanedTitleToks.map((t) => t.lower).join(' ');
        inode.cleanedTitleToks = cleanedTitleToks;
        inode.titleTokensLower = new Set(cleanedTitleToks.map((t) => t.baseLower));
        const titleVariantLowers = new Set();
        const { variants: titleVariants, colonLhsLower } = preTitleMeta.get(inode.id) || { variants: [], colonLhsLower: '' };

        if (cleanedTitle && !isRegexTrigger(cleanedTitle) && !isPurelyNumeric(cleanedTitle) && !isMacroOnly(cleanedTitle)) {
            registerAlias(inode.id, cleanedTitle, {
                source: 'title',
                formQuality: 'literal',
                baseConf: 0.94,
                inOwnTitle: true,
            });
            if (cleanedTitleToks.length >= 2 && cleanedTitleToks[0].lower === 'the') {
                const withoutThe = cleanedTitle.replace(/^the\s+/i, '').trim();
                if (withoutThe.length >= 2) {
                    const wtLower = tokenizeAliasString(withoutThe).map((t) => t.lower).join(' ');
                    if (wtLower) titleVariantLowers.add(wtLower);
                    registerAlias(inode.id, withoutThe, {
                        source: 'derived',
                        formQuality: 'literal',
                        baseConf: 0.84,
                        isDerivedArticleless: true,
                        inOwnTitle: true,
                    });
                }
            }
            for (const v of titleVariants) {
                const vToks = tokenizeAliasString(v.text);
                if (vToks.length === 0 || vToks.length > 7) continue;
                const vLower = vToks.map((t) => t.lower).join(' ');
                if (vLower) titleVariantLowers.add(vLower);
                for (const vt of vToks) inode.titleTokensLower.add(vt.baseLower);
                registerAlias(inode.id, v.text, {
                    source: v.source || 'title',
                    formQuality: 'literal',
                    baseConf: v.baseConf || 0.88,
                    requireCapInText: !!v.requireCapInText,
                    inOwnTitle: true,
                });
                if (vToks.length >= 2 && vToks[0].lower === 'the') {
                    const vNoThe = v.text.replace(/^the\s+/i, '').trim();
                    if (vNoThe.length >= 2) {
                        const vNoTheLower = tokenizeAliasString(vNoThe).map((t) => t.lower).join(' ');
                        if (vNoTheLower) titleVariantLowers.add(vNoTheLower);
                        registerAlias(inode.id, vNoThe, {
                            source: 'derived',
                            formQuality: 'literal',
                            baseConf: 0.80,
                            isDerivedArticleless: true,
                            requireCapInText: !!v.requireCapInText,
                            inOwnTitle: true,
                        });
                    }
                }
            }
        }

        const selfIdentitySet = new Set();
        if (cleanedTitleLower) selfIdentitySet.add(cleanedTitleLower);
        for (const vl of titleVariantLowers) selfIdentitySet.add(vl);
        if (inode.rawComment) selfIdentitySet.add(foldLatinDiacritics(normalizeAliasDisplay(inode.rawComment)).toLocaleLowerCase());

        for (const rawKey of inode.primaryKeys) {
            const key = normalizeAliasDisplay(rawKey);
            if (!key || isRegexTrigger(key) || isPurelyNumeric(key) || isMacroOnly(key)) continue;
            const keyToks = tokenizeAliasString(key);
            if (keyToks.length === 0 || keyToks.length > 7) continue;
            const keyClass = classifyPrimaryKey(
                key,
                keyToks,
                cleanedTitleLower,
                titleVariantLowers,
                cleanedTitleToks,
                colonLhsLower,
                colonLhsCounts,
            );
            if (keyClass.reject) continue;

            const keyLower = keyToks.map((t) => t.lower).join(' ');
            selfIdentitySet.add(keyLower);

            const isShortenedTitleTrigger =
                cleanedTitleToks.length >= 2 &&
                keyToks.length < cleanedTitleToks.length &&
                (cleanedTitleLower.startsWith(keyLower + ' ') || cleanedTitleLower.endsWith(' ' + keyLower));

            const prevTitleTok =
                keyToks.length === 1 && cleanedTitleToks.length >= 2 && cleanedTitleLower.endsWith(' ' + keyLower)
                    ? cleanedTitleToks[cleanedTitleToks.length - 2]
                    : null;
            const isSurnameTrigger =
                !!prevTitleTok &&
                prevTitleTok.hasUpper &&
                !HONORIFIC_TITLES.has(prevTitleTok.lower) &&
                !isCommonEnglishWord(prevTitleTok.lower);

            const isExactOrVariant = keyLower === cleanedTitleLower || titleVariantLowers.has(keyLower);
            registerAlias(inode.id, key, {
                source: 'primary',
                formQuality: 'literal',
                baseConf: isExactOrVariant ? 0.94 : keyClass.inOwnTitle ? 0.84 : 0.74,
                isShortenedTitleTrigger,
                isSurnameTrigger,
                requireCapInText: keyClass.requireCapInText,
                inOwnTitle: keyClass.inOwnTitle,
            });
            if (keyToks.length >= 2 && keyToks[0].lower === 'the') {
                const withoutThe = key.replace(/^the\s+/i, '').trim();
                if (withoutThe.length >= 2) {
                    registerAlias(inode.id, withoutThe, {
                        source: 'derived',
                        formQuality: 'literal',
                        baseConf: keyClass.inOwnTitle ? 0.78 : 0.72,
                        isDerivedArticleless: true,
                        requireCapInText: keyClass.requireCapInText,
                        inOwnTitle: keyClass.inOwnTitle,
                    });
                }
            }
        }

        const { found, maskedSpans } = extractExplicitAliases(inode.cleanedText, selfIdentitySet);
        inode.maskedSpans = maskedSpans;
        for (const exAlias of found) {
            if (isRegexTrigger(exAlias) || isPurelyNumeric(exAlias) || isMacroOnly(exAlias)) continue;
            const exToks = tokenizeAliasString(exAlias);
            if (exToks.length === 0 || exToks.length > 7) continue;
            registerAlias(inode.id, exAlias, {
                source: 'explicit',
                formQuality: 'literal',
                baseConf: 0.90,
            });
            if (exToks.length >= 2 && exToks[0].lower === 'the') {
                const withoutThe = exAlias.replace(/^the\s+/i, '').trim();
                if (withoutThe.length >= 2) {
                    registerAlias(inode.id, withoutThe, {
                        source: 'derived',
                        formQuality: 'literal',
                        baseConf: 0.80,
                        isDerivedArticleless: true,
                    });
                }
            }
        }

        for (const tok of inode.tokens) {
            if (isInsideSpans(tok.start, tok.end, inode.maskedSpans)) continue;
            const norm = normalizeThematicWord(tok.baseLower);
            if (norm) {
                inode.contextTermCounts.set(norm, (inode.contextTermCounts.get(norm) || 0) + 1);
            }
        }

        const y = maybeYield(yieldState);
        if (y) await y;
    }

    const byFirstToken = new Map();
    const indexFirstToken = (firstTok, meta) => {
        if (!byFirstToken.has(firstTok)) byFirstToken.set(firstTok, []);
        const list = byFirstToken.get(firstTok);
        if (!list.includes(meta)) list.push(meta);
    };
    for (const meta of patternMeta.values()) {
        const first = meta.tokens[0];
        indexFirstToken(first, meta);
        const firstBase = first.replace(/(?:'s|')$/i, '');
        if (firstBase && firstBase !== first) indexFirstToken(firstBase, meta);
        if (meta.tokenCount === 1 && firstBase && !isCommonEnglishWord(firstBase)) {
            for (const stem of singularizeSimple(firstBase)) {
                if (stem && stem.length >= 3 && !isCommonEnglishWord(stem)) {
                    indexFirstToken(stem, meta);
                }
            }
        }
    }
    for (const list of byFirstToken.values()) {
        list.sort((a, b) => b.tokenCount - a.tokenCount || b.charLen - a.charLen || (a.normKey < b.normKey ? -1 : 1));
    }

    const contextDf = new Map();
    for (const inode of canonicalNodes) {
        for (const term of inode.contextTermCounts.keys()) {
            contextDf.set(term, (contextDf.get(term) || 0) + 1);
        }
    }
    const maxContextDf = Math.max(3, Math.floor(N * 0.15));

    const pairEvidence = new Map();
    const getPair = (srcId, tgtId) => {
        const eid = graphEdgeId(srcId, tgtId);
        let pair = pairEvidence.get(eid);
        if (!pair) {
            const [idA, idB] = srcId < tgtId ? [srcId, tgtId] : [tgtId, srcId];
            pair = {
                id: eid,
                idA,
                idB,
                aToB: new Map(),
                bToA: new Map(),
                theme: null,
            };
            pairEvidence.set(eid, pair);
        }
        return pair;
    };

    const recordDirectMention = (srcId, tgtId, displayAlias, conf, sourceKind) => {
        if (srcId === tgtId) return;
        const pair = getPair(srcId, tgtId);
        const dirMap = srcId === pair.idA ? pair.aToB : pair.bToA;
        const key = displayAlias.toLocaleLowerCase();
        const prev = dirMap.get(key);
        if (prev) {
            prev.count++;
            if (conf > prev.conf) {
                prev.conf = conf;
                prev.display = displayAlias;
                prev.sourceKind = sourceKind;
            }
        } else {
            dirMap.set(key, { display: displayAlias, conf, count: 1, sourceKind });
        }
    };

    for (let nIdx = 0; nIdx < canonicalNodes.length; nIdx++) {
        const inode = canonicalNodes[nIdx];
        const tokens = inode.tokens;
        if (tokens.length === 0) continue;

        const candidates = [];
        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (isInsideSpans(tok.start, tok.end, inode.maskedSpans)) continue;

            const firstKeys = [tok.lower];
            if (tok.isPossessive && tok.baseLower !== tok.lower) firstKeys.push(tok.baseLower);
            if (tok.baseLower.length >= 4 && !isCommonEnglishWord(tok.baseLower)) {
                for (const stem of singularizeSimple(tok.baseLower)) {
                    if (stem && stem.length >= 3 && !isCommonEnglishWord(stem) && !firstKeys.includes(stem)) {
                        firstKeys.push(stem);
                    }
                }
            }
            const triedPatterns = new Set();

            for (const fk of firstKeys) {
                const patterns = byFirstToken.get(fk);
                if (!patterns) continue;
                for (let p = 0; p < patterns.length; p++) {
                    const pat = patterns[p];
                    if (triedPatterns.has(pat.normKey)) continue;
                    const len = pat.tokenCount;
                    if (i + len > tokens.length) continue;

                    let matched = true;
                    let isSingleMorphPlural = false;
                    let usedTailMorph = false;
                    for (let k = 0; k < len; k++) {
                        const cur = tokens[i + k];
                        if (isInsideSpans(cur.start, cur.end, inode.maskedSpans)) {
                            matched = false;
                            break;
                        }
                        if (k > 0 && (cur.sentIdx !== tok.sentIdx || !cur.isCleanSpaceGap)) {
                            matched = false;
                            break;
                        }
                        const isLast = k === len - 1;
                        const want = pat.tokens[k];
                        const wantBase = want.replace(/(?:'s|')$/i, '');
                        let tokMatches =
                            cur.lower === want ||
                            (cur.isPossessive && cur.baseLower === wantBase) ||
                            (wantBase !== want && cur.baseLower === wantBase);
                        if (!tokMatches && isLast && len >= 2 && morphTokenMatch(cur.baseLower, wantBase, 3)) {
                            tokMatches = true;
                            usedTailMorph = true;
                        }
                        if (
                            !tokMatches &&
                            len === 1 &&
                            !isCommonEnglishWord(wantBase) &&
                            !isCommonEnglishWord(cur.baseLower) &&
                            morphTokenMatch(cur.baseLower, wantBase, 4)
                        ) {
                            tokMatches = true;
                            isSingleMorphPlural = true;
                        }
                        if (!tokMatches) {
                            matched = false;
                            break;
                        }
                    }
                    if (!matched) continue;
                    triedPatterns.add(pat.normKey);

                    const ownersMap = aliasMap.get(pat.normKey);
                    if (!ownersMap || ownersMap.size === 0) continue;

                    candidates.push({
                        startTok: i,
                        endTok: i + len - 1,
                        tokenCount: len,
                        charLen: pat.charLen,
                        normKey: pat.normKey,
                        patTokens: pat.tokens,
                        ownersMap,
                        isSingleMorphPlural,
                        usedTailMorph,
                        hasLiteralOwner: [...ownersMap.values()].some((o) => o.hasLiteralForm),
                    });
                }
            }
        }

        candidates.sort(
            (a, b) =>
                b.tokenCount - a.tokenCount ||
                Number(b.hasLiteralOwner) - Number(a.hasLiteralOwner) ||
                b.charLen - a.charLen ||
                a.startTok - b.startTok ||
                (a.normKey < b.normKey ? -1 : 1),
        );

        const occupied = new Uint8Array(tokens.length);
        const ambiguousSpans = [];

        const markOccupied = (s, e) => {
            for (let t = s; t <= e; t++) occupied[t] = 1;
        };
        const isAnyOccupied = (s, e) => {
            for (let t = s; t <= e; t++) if (occupied[t]) return true;
            return false;
        };

        for (const cand of candidates) {
            if (isAnyOccupied(cand.startTok, cand.endTok)) continue;

            const startTokObj = tokens[cand.startTok];
            const isSingle = cand.tokenCount === 1;
            const ownersAll = [...cand.ownersMap.values()];

            let spanCapCount = 0;
            for (let t = cand.startTok; t <= cand.endTok; t++) {
                if (tokens[t].hasUpper) spanCapCount++;
            }
            const spanHasProperCap =
                spanCapCount >= 2 || (spanCapCount === 1 && !startTokObj.isSentenceStart);
            const prevTok =
                cand.startTok > 0 && tokens[cand.startTok - 1].sentIdx === startTokObj.sentIdx
                    ? tokens[cand.startTok - 1]
                    : null;

            const lastSpanTok = tokens[cand.endTok];
            const candAllCommon =
                !isSingle && cand.patTokens && cand.patTokens.every((pt) => isCommonEnglishWord(pt.replace(/(?:'s|')$/i, '')));

            let eligibleOwners = ownersAll.filter((owner) => {
                if (owner.requireCapInText && !spanHasProperCap) {
                    return false;
                }
                if (cand.usedTailMorph && candAllCommon && !spanHasProperCap) {
                    const targetTitleToks = internalById.get(owner.nodeId)?.titleTokensLower;
                    if (!targetTitleToks || !targetTitleToks.has(lastSpanTok.baseLower)) {
                        return false;
                    }
                }
                if (isSingle) {
                    if (cand.isSingleMorphPlural && (owner.isCommonSingle || owner.hasAllUpperAcronym || owner.isSurnameTrigger)) {
                        return false;
                    }
                    if (owner.hasAllUpperAcronym && !owner.hasNonAcronymForm) {
                        if (!startTokObj.isAllUpper) return false;
                    }
                    if (
                        owner.isSurnameTrigger &&
                        prevTok &&
                        prevTok.hasUpper &&
                        !HONORIFIC_TITLES.has(prevTok.baseLower) &&
                        !internalById.get(owner.nodeId)?.titleTokensLower?.has(prevTok.baseLower)
                    ) {
                        return false;
                    }
                }
                return true;
            });
            if (eligibleOwners.length === 0) continue;

            if (isSingle && startTokObj.isAllUpper) {
                const acronymOwners = eligibleOwners.filter((o) => o.hasAllUpperAcronym);
                if (acronymOwners.length > 0 && acronymOwners.length < eligibleOwners.length) {
                    eligibleOwners = acronymOwners;
                }
            }

            const anyCommonSingle = isSingle && eligibleOwners.some((o) => o.isCommonSingle);
            if (anyCommonSingle) {
                const validCommon = validateCommonWordOccurrence(tokens, cand.startTok, inode.cleanedText, eligibleOwners);
                if (!validCommon) {
                    eligibleOwners = eligibleOwners.filter((o) => !o.isCommonSingle);
                    if (eligibleOwners.length === 0) continue;
                }
            }

            const sentStartIdx = (() => {
                let s = cand.startTok;
                while (s > 0 && tokens[s - 1].sentIdx === startTokObj.sentIdx) s--;
                return tokens[s].start;
            })();
            const beforeInSent = inode.cleanedText.slice(sentStartIdx, startTokObj.start);
            const isDifferentiated = DIFFERENTIATION_RE.test(beforeInSent);

            const selfOwner = eligibleOwners.find((o) => o.nodeId === inode.id);
            if (selfOwner) {
                const selfIsIdentity = selfOwner.hasExactTitle || selfOwner.hasExplicit || selfOwner.inOwnTitle;
                if (!selfIsIdentity && !isDifferentiated) {
                    const extIdentityOwners = eligibleOwners.filter(
                        (o) => o.nodeId !== inode.id && (o.hasExactTitle || o.hasExplicit || o.inOwnTitle),
                    );
                    if (extIdentityOwners.length === 1) {
                        eligibleOwners = extIdentityOwners;
                    } else {
                        markOccupied(cand.startTok, cand.endTok);
                        inode.matchedMentionTokenRanges.push([cand.startTok, cand.endTok]);
                        continue;
                    }
                } else {
                    markOccupied(cand.startTok, cand.endTok);
                    inode.matchedMentionTokenRanges.push([cand.startTok, cand.endTok]);
                    continue;
                }
            }

            if (isDifferentiated && inode.selfAliasKeys.has(cand.normKey)) {
                markOccupied(cand.startTok, cand.endTok);
                continue;
            }

            markOccupied(cand.startTok, cand.endTok);
            inode.matchedMentionTokenRanges.push([cand.startTok, cand.endTok]);

            if (eligibleOwners.length === 1) {
                const owner = eligibleOwners[0];
                let conf = owner.baseConf;
                if (owner.isCommonSingle) conf = Math.max(0.65, conf - 0.10);
                recordDirectMention(inode.id, owner.nodeId, owner.bestDisplay, conf, owner.hasExactTitle ? 'title' : owner.hasExplicit ? 'explicit' : 'primary');
            } else {
                ambiguousSpans.push({ cand, eligibleOwners });
            }
        }

        for (const { cand, eligibleOwners } of ambiguousSpans) {
            const sentIdx = tokens[cand.startTok].sentIdx;
            const localTerms = new Set();
            const winStart = Math.max(0, cand.startTok - 14);
            const winEnd = Math.min(tokens.length - 1, cand.endTok + 14);
            for (let t = winStart; t <= winEnd; t++) {
                if (t >= cand.startTok && t <= cand.endTok) continue;
                if (tokens[t].sentIdx !== sentIdx) continue;
                const norm = normalizeThematicWord(tokens[t].baseLower);
                if (!norm) continue;
                const df = contextDf.get(norm) || 0;
                if (df > 0 && df <= maxContextDf) {
                    localTerms.add(norm);
                }
            }

            const scored = eligibleOwners.map((owner) => {
                const targetNode = internalById.get(owner.nodeId);
                let contextScore = 0;
                let contextHits = 0;
                for (const term of localTerms) {
                    if (targetNode.contextTermCounts.has(term)) {
                        const df = contextDf.get(term) || 1;
                        const idf = Math.log(1 + Math.max(N, 12) / df);
                        contextScore += idf;
                        contextHits++;
                    }
                }
                return { owner, contextScore, contextHits };
            });

            scored.sort((a, b) => b.contextScore - a.contextScore || b.contextHits - a.contextHits || (a.owner.nodeId < b.owner.nodeId ? -1 : 1));
            const best = scored[0];
            const second = scored[1];

            if (
                best.contextHits >= 2 &&
                best.contextScore >= 2.0 &&
                best.contextScore >= (second ? second.contextScore * 1.5 : 0) &&
                best.contextScore - (second ? second.contextScore : 0) >= 1.2
            ) {
                const conf = Math.min(0.84, Math.max(0.68, best.owner.baseConf - 0.14));
                recordDirectMention(inode.id, best.owner.nodeId, best.owner.bestDisplay, conf, 'disambiguated');
                continue;
            }

            const exactTitleOwners = eligibleOwners.filter((o) => o.hasExactTitle && o.hasLiteralForm);
            const nonSecondaryOwners = eligibleOwners.filter((o) => !o.onlyShortenedTrigger && !o.onlyDerivedArticleless);
            if (exactTitleOwners.length === 1 && nonSecondaryOwners.length === 1 && exactTitleOwners[0] === nonSecondaryOwners[0]) {
                const winner = exactTitleOwners[0];
                let conf = Math.min(0.88, winner.baseConf - 0.06);
                if (winner.isCommonSingle) conf = Math.max(0.65, conf - 0.10);
                recordDirectMention(inode.id, winner.nodeId, winner.bestDisplay, conf, 'title-priority');
            }
        }

        const resolveTitleSubjectPhrase = (phrase) => {
            const pToks = tokenizeAliasString(phrase);
            if (!pToks.length) return;
            const pKey = pToks.map((t) => t.baseLower).join(' ');
            const ownersMap = aliasMap.get(pKey);
            if (!ownersMap) return;
            const extOwners = [...ownersMap.values()].filter(
                (o) => o.nodeId !== inode.id && (!o.isCommonSingle || pToks.some((t) => t.hasUpper)),
            );
            if (extOwners.length === 1) {
                const owner = extOwners[0];
                recordDirectMention(inode.id, owner.nodeId, owner.bestDisplay, Math.min(0.90, owner.baseConf), 'title-subject');
            }
        };
        const possTitleMatch = inode.cleanedTitle.match(/^([\p{Lu}][\p{L}\p{N}.' -]{1,36}?)(?:'s|’s)\s+(.+)$/u);
        if (possTitleMatch) {
            resolveTitleSubjectPhrase(possTitleMatch[1]);
        }
        const vsTitleMatch = inode.cleanedTitle.match(/^(.+?)\s+(?:vs\.?|versus)\s+(.+?)$/iu);
        if (vsTitleMatch) {
            resolveTitleSubjectPhrase(vsTitleMatch[1]);
            resolveTitleSubjectPhrase(vsTitleMatch[2]);
        }

        const y = maybeYield(yieldState);
        if (y) await y;
    }

    const nodeSegments = new Map();
    const ngramDocSets = new Map();

    const recordGram = (gram, nodeId) => {
        let set = ngramDocSets.get(gram);
        if (!set) {
            set = new Set();
            ngramDocSets.set(gram, set);
        }
        set.add(nodeId);
    };

    for (let nIdx = 0; nIdx < canonicalNodes.length; nIdx++) {
        const inode = canonicalNodes[nIdx];
        const tokens = inode.tokens;

        const maskedTok = new Uint8Array(tokens.length);
        for (const [s, e] of inode.matchedMentionTokenRanges) {
            for (let t = s; t <= e; t++) maskedTok[t] = 1;
        }
        for (let t = 0; t < tokens.length; t++) {
            if (isInsideSpans(tokens[t].start, tokens[t].end, inode.maskedSpans)) maskedTok[t] = 2;
        }

        const lines = inode.cleanedText.split('\n');
        const lineInfos = [];
        let cursor = 0;
        for (const line of lines) {
            const start = cursor;
            const end = start + line.length;
            const labelMatch = line.match(GENERIC_FIELD_LABEL_RE);
            const labelEnd = labelMatch ? start + labelMatch[0].length : start;
            const isCosmetic = COSMETIC_FIELD_RE.test(line);
            lineInfos.push({ start, end, labelEnd, isCosmetic });
            cursor = end + 1;
        }

        let linePtr = 0;
        const segments = [];
        let curSeg = [];
        let prevSent = -1;
        let prevLine = -1;
        let lastWasPlaceholder = false;

        for (let t = 0; t < tokens.length; t++) {
            const tok = tokens[t];
            while (linePtr + 1 < lineInfos.length && tok.start > lineInfos[linePtr].end) linePtr++;
            const lInfo = lineInfos[linePtr];

            if (tok.sentIdx !== prevSent || linePtr !== prevLine) {
                if (curSeg.length > 0) {
                    segments.push(curSeg);
                    curSeg = [];
                }
                prevSent = tok.sentIdx;
                prevLine = linePtr;
                lastWasPlaceholder = false;
            }
            if (maskedTok[t] === 2) {
                if (curSeg.length > 0) {
                    segments.push(curSeg);
                    curSeg = [];
                }
                lastWasPlaceholder = false;
                continue;
            }
            if (maskedTok[t] === 1) {
                if (!lastWasPlaceholder) {
                    curSeg.push({ rawLower: '<E>', isCosmetic: !!lInfo?.isCosmetic, isPlaceholder: true });
                    lastWasPlaceholder = true;
                }
                continue;
            }
            lastWasPlaceholder = false;
            if (lInfo && tok.end <= lInfo.labelEnd) continue;

            const rawLower = tok.baseLower.replace(/'s$|'$/g, '');
            if (rawLower.length >= 2) {
                curSeg.push({ rawLower, isCosmetic: !!lInfo?.isCosmetic, isPlaceholder: false });
            }
        }
        if (curSeg.length > 0) segments.push(curSeg);

        nodeSegments.set(inode.id, segments);

        for (const seg of segments) {
            if (seg.length >= 5) {
                for (let i = 0; i <= seg.length - 5; i++) {
                    recordGram(
                        '5:' + seg[i].rawLower + ' ' + seg[i + 1].rawLower + ' ' + seg[i + 2].rawLower + ' ' + seg[i + 3].rawLower + ' ' + seg[i + 4].rawLower,
                        inode.id,
                    );
                }
            }
            if (seg.length >= 3) {
                for (let i = 0; i <= seg.length - 3; i++) {
                    recordGram(
                        '3:' + seg[i].rawLower + ' ' + seg[i + 1].rawLower + ' ' + seg[i + 2].rawLower,
                        inode.id,
                    );
                }
            }
        }

        const y = maybeYield(yieldState);
        if (y) await y;
    }

    const termVectors = new Map();
    const thematicPostings = new Map();

    for (let nIdx = 0; nIdx < canonicalNodes.length; nIdx++) {
        const inode = canonicalNodes[nIdx];
        const segments = nodeSegments.get(inode.id) || [];
        const counts = new Map();

        const flatWords = [];
        for (const seg of segments) {
            for (const item of seg) if (!item.isPlaceholder) flatWords.push(item.rawLower);
        }
        const flatJoined = ' ' + flatWords.join(' ') + ' ';
        const hasContractKillerPhrase = flatJoined.includes(' contract killer ') || flatJoined.includes(' contract killers ');
        const hasLethalContractContext =
            hasContractKillerPhrase ||
            flatWords.some((w) => w === 'assassin' || w === 'assassins' || w === 'assassinate' || w === 'murder' || w === 'murderer' || w === 'hitman');

        for (const seg of segments) {
            const mult = new Float32Array(seg.length);
            mult.fill(1.0);
            if (seg.length >= 5) {
                for (let i = 0; i <= seg.length - 5; i++) {
                    const gram = '5:' + seg[i].rawLower + ' ' + seg[i + 1].rawLower + ' ' + seg[i + 2].rawLower + ' ' + seg[i + 3].rawLower + ' ' + seg[i + 4].rawLower;
                    const df = ngramDocSets.get(gram)?.size || 0;
                    if (df >= 3) {
                        const ratio = N > 0 ? df / N : 1;
                        const factor = df >= 5 || ratio >= 0.08 || seg[i].isCosmetic ? 0 : 0.25;
                        for (let k = i; k < i + 5; k++) {
                            if (factor < mult[k]) mult[k] = factor;
                        }
                    }
                }
            }
            if (N >= 12 && seg.length >= 3) {
                for (let i = 0; i <= seg.length - 3; i++) {
                    const gram = '3:' + seg[i].rawLower + ' ' + seg[i + 1].rawLower + ' ' + seg[i + 2].rawLower;
                    const df = ngramDocSets.get(gram)?.size || 0;
                    if (df >= 5) {
                        for (let k = i; k < i + 3; k++) {
                            mult[k] = 0;
                        }
                    }
                }
            }

            for (let i = 0; i < seg.length; i++) {
                if (seg[i].isPlaceholder || mult[i] <= 0) continue;
                const w = seg[i].rawLower;
                if (
                    w === 'contract' &&
                    i + 1 < seg.length &&
                    !seg[i + 1].isPlaceholder &&
                    (seg[i + 1].rawLower === 'killer' || seg[i + 1].rawLower === 'killers')
                ) {
                    counts.set('assassin', (counts.get('assassin') || 0) + mult[i]);
                    i++;
                    continue;
                }
                let term = normalizeThematicWord(w);
                if (!term) continue;

                if (hasLethalContractContext) {
                    if (term === 'eliminate' || term === 'assassinate') term = 'murder';
                    else if (term === 'bounty') term = 'payment';
                    else if (term === 'victim') term = 'target';
                }

                counts.set(term, (counts.get(term) || 0) + mult[i]);
            }
        }

        termVectors.set(inode.id, counts);
        for (const term of counts.keys()) {
            let list = thematicPostings.get(term);
            if (!list) {
                list = [];
                thematicPostings.set(term, list);
            }
            list.push(inode.id);
        }

        const y = maybeYield(yieldState);
        if (y) await y;
    }

    const maxThematicDf = Math.max(3, Math.floor(N * 0.10));
    const termIdf = new Map();
    for (const [term, ids] of thematicPostings) {
        if (ids.length <= maxThematicDf) {
            termIdf.set(term, Math.log(1 + N / ids.length));
        }
    }

    const nodeNorms = new Map();
    for (const inode of canonicalNodes) {
        const vec = termVectors.get(inode.id);
        let sumSq = 0;
        for (const [term, count] of vec) {
            const idf = termIdf.get(term);
            if (!idf) continue;
            const w = (1 + Math.log(count)) * idf;
            sumSq += w * w;
        }
        nodeNorms.set(inode.id, Math.sqrt(sumSq));
    }

    const themeAccum = new Map();
    let postingSteps = 0;
    for (const [term, ids] of thematicPostings) {
        if (ids.length < 2 || ids.length > maxThematicDf) continue;
        const idf = termIdf.get(term);
        if (!idf) continue;
        const idfSq = idf * idf;
        for (let i = 0; i < ids.length; i++) {
            const idA = ids[i];
            const tfA = 1 + Math.log(termVectors.get(idA).get(term));
            for (let j = i + 1; j < ids.length; j++) {
                const idB = ids[j];
                const tfB = 1 + Math.log(termVectors.get(idB).get(term));
                const contrib = idfSq * tfA * tfB;
                const key = idA + '\0' + idB;
                let acc = themeAccum.get(key);
                if (!acc) {
                    acc = { idA, idB, dot: 0, terms: [] };
                    themeAccum.set(key, acc);
                }
                acc.dot += contrib;
                acc.terms.push({ term, contrib });
            }
        }
        if (++postingSteps % 200 === 0) {
            const y = maybeYield(yieldState);
            if (y) await y;
        }
    }

    for (const acc of themeAccum.values()) {
        if (acc.terms.length < 3) continue;
        const normA = nodeNorms.get(acc.idA) || 0;
        const normB = nodeNorms.get(acc.idB) || 0;
        if (normA <= 0 || normB <= 0) continue;
        const cos = acc.dot / (normA * normB);
        if (cos < 0.58) continue;

        acc.terms.sort((a, b) => b.contrib - a.contrib || (a.term < b.term ? -1 : 1));
        const topTerms = acc.terms.slice(0, 5).map((item) => item.term);
        const themeScore = clamp01(Math.min(0.62, 0.19 + 0.43 * cos));
        const themeConf = clamp01(Math.min(0.58, 0.15 + 0.41 * cos));

        const pair = getPair(acc.idA, acc.idB);
        pair.theme = { score: themeScore, confidence: themeConf, cos, terms: topTerms };
    }

    const localEdges = [];
    const sortedPairs = [...pairEvidence.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const targetInDegree = new Map();
    for (const pair of sortedPairs) {
        if (pair.aToB.size > 0) targetInDegree.set(pair.idB, (targetInDegree.get(pair.idB) || 0) + 1);
        if (pair.bToA.size > 0) targetInDegree.set(pair.idA, (targetInDegree.get(pair.idA) || 0) + 1);
    }

    const summarizeDirection = (dirMap) => {
        if (dirMap.size === 0) return { conf: 0, reasons: [], hasExactTitle: false, totalCount: 0, distinctAliases: 0 };
        const items = [...dirMap.values()].sort(
            (a, b) => b.conf - a.conf || (a.display < b.display ? -1 : a.display > b.display ? 1 : 0),
        );
        const maxConf = items[0].conf;
        let totalCount = 0;
        let hasExactTitle = false;
        for (const item of items) {
            totalCount += item.count;
            if (item.sourceKind === 'title' || item.sourceKind === 'explicit' || item.sourceKind === 'title-subject') {
                hasExactTitle = true;
            }
        }
        const multiAliasBonus = items.length >= 2 ? 0.02 : 0;
        const conf = clamp01(Math.min(0.96, maxConf + multiAliasBonus));
        const reasons = items.map((item) => `Direct mention of “${item.display}” (${item.count})`);
        return { conf, reasons, hasExactTitle, totalCount, distinctAliases: items.length };
    };

    const computeDirectWeight = (summary, targetId, isReciprocal, theme) => {
        const tierBase = summary.hasExactTitle ? 0.54 : 0.40;
        const confPart = 0.32 * summary.conf;
        const supportBonus = summary.distinctAliases >= 2 ? 0.06 : summary.totalCount >= 2 ? 0.04 : 0;
        let w = tierBase + confPart + supportBonus + (theme ? 0.08 * theme.score : 0);
        const inDeg = targetInDegree.get(targetId) || 1;
        if (!isReciprocal && N >= 25 && inDeg >= Math.max(8, N * 0.06) && summary.totalCount === 1 && summary.distinctAliases === 1) {
            const hubPenalty = Math.min(0.24, Math.log2(inDeg / 6) * 0.075);
            w = Math.max(0.36, w - hubPenalty);
        }
        return clamp01(Math.min(0.95, w));
    };

    for (const pair of sortedPairs) {
        const dAB = summarizeDirection(pair.aToB);
        const dBA = summarizeDirection(pair.bToA);
        const hasAB = dAB.conf > 0;
        const hasBA = dBA.conf > 0;
        const theme = pair.theme;

        if (!hasAB && !hasBA && !theme) continue;

        let source, target, directed, weight, confidence;
        const reasons = [];

        if (hasAB && hasBA) {
            source = pair.idA;
            target = pair.idB;
            directed = false;
            const maxConf = Math.max(dAB.conf, dBA.conf);
            confidence = clamp01(Math.min(0.98, maxConf + 0.04));
            const wAB = computeDirectWeight(dAB, pair.idB, true, theme);
            const wBA = computeDirectWeight(dBA, pair.idA, true, theme);
            const inDegA = targetInDegree.get(pair.idA) || 1;
            const inDegB = targetInDegree.get(pair.idB) || 1;
            const megaHubThreshold = Math.max(12, N * 0.08);
            const isUmbrellaRecip =
                N >= 25 &&
                ((inDegA >= megaHubThreshold && dBA.totalCount === 1 && dBA.distinctAliases === 1) ||
                    (inDegB >= megaHubThreshold && dAB.totalCount === 1 && dAB.distinctAliases === 1));
            const recipBonus = isUmbrellaRecip ? 0.05 : 0.10;
            const hubDamp = isUmbrellaRecip ? 0.06 : 0;
            weight = clamp01(Math.min(0.99, Math.max(wAB, wBA) + recipBonus - hubDamp));
            reasons.push(...dAB.reasons, ...dBA.reasons, 'Reciprocal references');
            if (theme) reasons.push('Shared distinctive terms: ' + theme.terms.join(', '));
        } else if (hasAB) {
            source = pair.idA;
            target = pair.idB;
            directed = true;
            confidence = clamp01(dAB.conf);
            weight = computeDirectWeight(dAB, pair.idB, false, theme);
            reasons.push(...dAB.reasons);
            if (theme) reasons.push('Shared distinctive terms: ' + theme.terms.join(', '));
        } else if (hasBA) {
            source = pair.idB;
            target = pair.idA;
            directed = true;
            confidence = clamp01(dBA.conf);
            weight = computeDirectWeight(dBA, pair.idA, false, theme);
            reasons.push(...dBA.reasons);
            if (theme) reasons.push('Shared distinctive terms: ' + theme.terms.join(', '));
        } else {
            source = pair.idA;
            target = pair.idB;
            directed = false;
            confidence = clamp01(theme.confidence);
            weight = clamp01(theme.score);
            reasons.push('Shared distinctive terms: ' + theme.terms.join(', '));
        }

        if (weight < 0.15) continue;

        const nA = internalById.get(pair.idA);
        const nB = internalById.get(pair.idB);
        const localSignature = promptHash([nA.localFp, nB.localFp].sort().join('|'));
        const legacySignature = promptHash([nA.legacyFp, nB.legacyFp].sort().join('|'));

        const dismissedVal = preferences.dismissed?.[pair.id];
        if (dismissedVal && (dismissedVal === localSignature || dismissedVal === legacySignature)) {
            continue;
        }

        localEdges.push({
            id: pair.id,
            source,
            target,
            weight,
            confidence,
            directed,
            reasons,
            origin: 'local',
            signature: localSignature,
        });
    }

    const merged = new Map(localEdges.map((edge) => [edge.id, edge]));
    for (const edge of preferences.aiEdges || []) {
        if (byId.has(edge.source) && byId.has(edge.target) && !preferences.dismissed?.[edge.id]) {
            merged.set(edge.id, edge);
        }
    }
    for (const edge of preferences.manualEdges || []) {
        if (byId.has(edge.source) && byId.has(edge.target)) {
            merged.set(graphEdgeId(edge.source, edge.target), {
                ...edge,
                id: graphEdgeId(edge.source, edge.target),
                origin: 'manual',
                weight: 1,
                confidence: 1,
            });
        }
    }

    return { nodes, edges: [...merged.values()] };
}
