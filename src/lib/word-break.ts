/**
 * Bank alerts sometimes deliver a payee with no spaces: "URBANCLAPTECHNOLOGIES"
 * is one token where the shop is three words. The ledger stores the payee as
 * the bank wrote it, so the split has to happen before the row is written.
 *
 * A dictionary alone is not enough. A wrong split invents a shop that does not
 * exist, while a missed split only leaves the name as it already was. So a
 * split is accepted only when at least two real words appear, they cover most
 * of the token, and no 1-2 letter crumbs are left behind. Everything else is
 * returned exactly as it came in.
 */

/**
 * Words that may appear in a payee: shops, brands, cities, company suffixes and
 * the everyday English nouns bank alerts use. All lower case; matching is case
 * insensitive and the original spelling is kept in the output.
 */
const WORDS = new Set<string>([
  // Company suffixes and legal forms.
  "pvt", "pv", "ltd", "limited", "llp", "llc", "inc", "corp", "corporation",
  "company", "enterprise", "enterprises", "industries", "industry", "ventures",
  "venture", "associates", "associate", "traders", "trader", "trading",
  "suppliers", "supplies", "distributors", "distribution", "agencies", "agency",
  "consultants", "consulting", "advisors", "advisory", "management", "managers",
  "exports", "imports", "international", "national", "global", "private",

  // Money, banking and insurance.
  "bank", "banking", "credit", "debit", "finance", "financial", "capital",
  "investment", "investments", "securities", "mutual", "fund", "funds", "loan",
  "loans", "insurance", "premium", "policy", "charges", "charge", "fee", "fees",
  "payment", "payments", "upi", "neft", "imps", "rtgs", "nach", "autopay",
  "wallet", "card", "cards", "account", "refund", "cashback", "reversal",
  "interest", "deposit", "savings", "current", "mortgage", "lending",

  // Shops, food and retail.
  "store", "stores", "mart", "market", "markets", "super", "supermarket",
  "hypermarket", "basket", "fresh", "food", "foods", "restaurant", "restaurants",
  "cafe", "coffee", "bakery", "bakers", "sweets", "snacks", "juice", "dairy",
  "milk", "grocery", "groceries", "grocers", "grocer", "vegetables", "fruits",
  "chicken", "mutton", "fish", "meat", "pizza", "burger", "biryani", "kitchen",
  "hotel", "hotels", "resorts", "resort", "dining", "bar", "pub", "lounge",
  "shopping", "shop", "shoppe", "mall", "bazaar", "bazar", "emporium",
  "fashion", "fashions", "garments", "garment", "textile", "textiles",
  "apparel", "apparels", "footwear", "shoes", "sports", "toys", "gifts", "gift",
  "books", "stationery", "electronics", "electricals", "electric", "furniture",
  "decor", "home", "homes", "kitchenware", "optical", "opticals", "jewellery",
  "jewelry", "jewellers", "gold", "silver", "cosmetics", "beauty", "salon",
  "spa", "wellness", "fitness", "gym", "clinic", "hospital", "hospitals",
  "pharmacy", "medical", "medicals", "health", "healthcare", "diagnostics",
  "labs", "laboratory", "dental", "care", "nursing", "ayurveda", "store",

  // Travel and transport.
  "travel", "travels", "tour", "tours", "tourism", "holidays", "holiday",
  "trip", "trips", "air", "airport", "airports", "domestic", "airlines", "airline",
  "airways", "flight", "flights",
  "railway", "railways", "metro", "train", "trains", "bus", "buses", "taxi",
  "cab", "cabs", "ride", "rides", "rental", "rentals", "car", "cars", "bike",
  "bikes", "scooter", "parking", "fuel", "petrol", "diesel", "gas", "energy",
  "power", "solar", "electricity", "water", "utilities", "logistics",
  "courier", "couriers", "cargo", "shipping", "freight", "transport",
  "transports", "warehouse", "warehousing", "delivery", "express", "speed",

  // Technology and offices.
  "technology", "technologies", "tech", "software", "hardware", "systems",
  "system", "solutions", "solution", "services", "service", "digital",
  "infotech", "computers", "computer", "cyber", "web", "net", "network",
  "networks", "data", "cloud", "mobile", "mobiles", "telecom",
  "communications", "communication", "media", "studio", "studios", "design",
  "designs", "creative", "prints", "printing", "press", "graphics",
  "engineering", "engineers", "construction", "builders", "build", "infra",
  "infrastructure", "properties", "property", "realty", "estate", "estates",
  "housing", "developers", "development", "projects", "project", "works",
  "industries", "manufacturing", "textiles", "automobiles", "motors", "motor",
  "auto", "autos", "wheels", "tyres", "tyre", "spares", "parts", "tools",
  "machinery", "equipment", "equipments", "industries",

  // Common parts of a person's or shop's name.
  "family", "planning", "feeling", "urban", "clap", "yes", "madam", "sir",
  "and", "the", "new", "old", "royal", "star", "sun", "moon", "sky", "blue",
  "green", "red", "white", "black", "golden", "silver", "prime", "first",
  "best", "smart", "quick", "fast", "easy", "happy", "lucky", "ideal", "perfect",
  "modern", "classic", "grand", "central", "city", "town", "village", "nagar",
  "colony", "road", "street", "avenue", "park", "garden", "plaza", "square",
  "point", "zone", "hub", "world", "life", "living", "style", "styles",
  "choice", "select", "value", "quality", "trust", "friends", "brothers",
  "sales", "retail", "wholesale", "hunger", "box", "celebrity", "magic", "pin",
  "sons", "traders", "agency", "group", "holdings", "holding",
  // Words a bank prints inside a long company name, so the truncated tail is
  // the only unexplained piece left: "SEMOLINAKITCHENPRIVAT", "MSDEMIFINEFASHION".
  "semolina", "demi", "one", "ai", "ctrlx", "fine", "com",
  "solutions", "ventures", "associates", "academy", "school", "college",
  "institute", "university", "education", "learning", "classes", "tuition",
  "coaching", "library", "photo", "photography", "music", "events", "event",
  "wedding", "party", "celebration", "flowers", "florist", "nursery", "pets",
  "pet", "animal", "clinic", "laundry", "dry", "cleaners", "cleaning",
  "tailors", "tailor", "boutique", "makeup", "hair", "nails", "threading",

  // Everyday verbs/adjectives that close a payee.
  "success", "successful", "enterprises", "solutions", "systems", "works",
  "centre", "center", "complex", "arcade", "tower", "towers", "house",
  "bhavan", "niwas", "sadan", "sangam", "sagar", "udyog", "udyog",

  // Indian cities and states that appear glued to a shop name.
  "india", "indian", "delhi", "mumbai", "bombay", "bangalore", "bengaluru",
  "chennai", "madras", "hyderabad", "kolkata", "calcutta", "pune", "jaipur",
  "kochi", "cochin", "kerala", "tamil", "telangana", "karnataka", "gujarat",
  "maharashtra", "rajasthan", "punjab", "haryana", "noida", "gurgaon",
  "gurugram", "lucknow", "indore", "bhopal", "nagpur", "surat", "thane", "goa",
  "agra", "nashik", "vadodara", "coimbatore", "madurai", "mysore", "mysuru",
  "mangalore", "mangaluru", "vizag", "visakhapatnam", "patna", "ranchi",
  "bhubaneswar", "chandigarh", "dehradun", "shimla", "jodhpur", "udaipur",
  "meerut", "ghaziabad", "faridabad", "ludhiana", "amritsar", "jalandhar",
  "guwahati", "raipur", "jabalpur", "gwalior", "aurangabad", "kolhapur",
  "solapur", "belgaum", "hubli", "davangere", "tumkur", "kolar", "hassan",
  "mandya", "udupi", "trivandrum", "thiruvananthapuram", "calicut", "kozhikode",
  "trichy", "tiruchirappalli", "salem", "erode", "tirupur", "vellore",
  "pondicherry", "puducherry", "warangal", "guntur", "vijayawada", "nellore",
  "tirupati", "kakinada", "rajahmundry", "kurnool", "anantapur", "karimnagar",

  // Banks, wallets and payment brands.
  "hdfc", "icici", "axis", "kotak", "indusind", "sbi", "rbl", "idfc", "idbi",
  "federal", "bandhan", "canara", "union", "baroda", "hsbc", "citi",
  "standard", "chartered", "dbs", "amex", "american", "mastercard", "visa",
  "rupay", "npci", "bhim",   "pay", "paytm", "phonepe", "gpay", "googlepay", "google", "mobikwik",
  "freecharge", "razorpay", "cashfree", "billdesk", "cred", "ecom", "commerce",

  // Shops and brands whose spelling is a real word too: keeping the whole
  // token scores higher than any split, so these never break apart.
  "swiggy", "zomato", "blinkit", "zepto", "bigbasket", "grofers",
  "policybazaar", "paisabazaar",
  "dmart", "instamart", "amazon", "flipkart", "myntra", "ajio", "meesho",
  "nykaa", "purplle", "tata", "reliance", "croma", "decathlon", "ikea",
  "pantaloons", "lifestyle", "westside", "trends", "bata", "puma", "adidas",
  "nike", "levis", "woodland", "pvr", "inox", "cinepolis", "bookmyshow",
  "netflix", "hotstar", "sonyliv", "zee5", "voot", "spotify", "gaana", "wynk",
  "uber", "ola", "rapido", "blusmart", "irctc", "redbus", "abhibus",
  "makemytrip", "goibibo", "yatra", "cleartrip", "easemytrip", "ixigo",
  "indigo", "spicejet", "vistara", "akasa", "airindia", "emirates",
  "lufthansa", "qatar", "etihad", "expedia", "booking", "oyo", "treebo",
  "fabhotels", "airbnb", "dominos", "pizzahut", "kfc", "mcdonalds",
  "subway", "starbucks", "barista", "chaayos", "thirdwave", "haldirams",
  "bikanervala", "naturals", "dunzo", "porter", "delhivery", "bluedart",
  "dtdc", "ekart", "xpressbees", "shiprocket", "indiapost", "fedex", "dhl",
  "aramex", "zerodha", "groww", "upstox", "smallcase", "kuvera", "indmoney",
  "kite", "angel", "motilal", "icicidirect", "hdfcsec", "kotaksec",
  "jio", "airtel", "vodafone", "bsnl", "hathway", "tataplay", "dishtv",
  "act", "fiber", "broadband", "recharge", "dth", "electricity", "gasbill",
]);

/**
 * Two-letter words that are real in a payee ("SP Travel", "DR Reddy"). They may
 * start or end a piece, but the two-known-word rule below still has to pass.
 */
const SHORT_WORDS = new Set<string>(["sp", "hp", "tv", "ac", "dc", "my", "dr", "mr", "ms"]);

/**
 * Misspellings the banks print themselves. A piece matches as the corrected
 * word and is written back corrected, so "RELIANCERETAILLIMITIED" files under
 * the same name as every other Reliance Retail row.
 */
const SPELLING_FIXES: Record<string, string> = {
  limitied: "limited",
  privat: "private",
};

/** The longest word in WORDS: a segmenter never has to look further. */
const MAX_WORD = 24;

/** A word piece scores its length squared; an unknown piece is a cost. */
const SEGMENT_COST = 0.6;
const UNKNOWN_LETTER_COST = 1.5;
/**
 * An unexplained run longer than this is not one shop name. Without the cap a
 * truncated token such as "URBANCLAPTECHNOLOGIESI" split as
 * "URBAN CLAP TECH NOLOGIESI".
 */
const MAX_UNKNOWN = 6;

/** A single known brand this long may stand alone once the cut tail is gone. */
const MIN_BRAND_LETTERS = 5;

/** A split needs this much evidence before it is allowed. */
const MIN_KNOWN_WORDS = 2;
const MIN_KNOWN_LETTERS = 6;
const MIN_KNOWN_RATIO = 0.5;
const MIN_LENGTH = 6;

interface Piece {
  known: boolean;
  text: string;
}

/** The corrected spelling of a piece, or null when the piece is not a word. */
function knownForm(piece: string): string | null {
  const fixed = SPELLING_FIXES[piece];
  if (fixed) return fixed;
  if (WORDS.has(piece)) return piece;
  if (piece.length === 2 && SHORT_WORDS.has(piece)) return piece;
  return null;
}

/** Keep the case the bank used when a spelling fix replaces the whole piece. */
function caseLike(original: string, word: string): string {
  if (original === original.toUpperCase()) return word.toUpperCase();
  if (original[0] && original[0] === original[0].toUpperCase()) {
    return `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`;
  }
  return word;
}

interface Path {
  score: number;
  pieces: Piece[];
  knownWords: number;
  knownLetters: number;
  /** Starting a path counts as "known": an unknown run may open a token. */
  lastKnown: boolean;
}

function isDelimited(value: string): boolean {
  return !/^[A-Za-z]+$/.test(value);
}

/**
 * Split one glued payee into words. A name that already has a space, a digit or
 * punctuation is returned untouched: only a single run of letters is a
 * candidate, so card payees such as "PAY*BLINKIT" are never rewritten.
 */
export function spaceGluedMerchant(value: string | null): string | null {
  if (value === null || value === "") return value;
  const text = value;
  if (text.length < MIN_LENGTH || text.length > 48) return value;
  if (isDelimited(text)) return value;

  // A web payee arrives as "WWWYESM" or "WWWIXIGOCOM". The `WWW` is a prefix,
  // not part of the shop name, so it always gets a space of its own.
  if (/^www[a-z]/i.test(text) && text.length > 4) {
    const tail = spaceGluedMerchant(text.slice(3)) ?? text.slice(3);
    return `${text.slice(0, 3)} ${tail}`;
  }

  const lower = text.toLowerCase();
  // A known whole word (a brand or a plain English word) is already right.
  if (WORDS.has(lower)) return value;

  const n = lower.length;
  const best: Array<Path | null> = new Array(n + 1).fill(null);
  best[0] = { score: 0, pieces: [], knownWords: 0, knownLetters: 0, lastKnown: true };

  for (let start = 0; start < n; start += 1) {
    const base = best[start];
    if (!base) continue;
    const limit = Math.min(MAX_WORD, n - start);
    for (let length = 1; length <= limit; length += 1) {
      const piece = lower.slice(start, start + length);
      const known = knownForm(piece);
      // Two unknown runs in a row are one run: splitting them only invents a
      // word boundary in the middle of a name ("TECH NOL OGIESI").
      if (!known && !base.lastKnown) continue;
      let score: number;
      if (known) {
        score = base.score + length * length - SEGMENT_COST;
      } else if (length >= 3 && length <= MAX_UNKNOWN) {
        // An unknown run is allowed, but it has to be long enough to be a
        // name in its own right ("GOOGOO"), never a one-letter crumb and
        // never the wreckage of a word the dictionary already knows.
        score = base.score - length * UNKNOWN_LETTER_COST - SEGMENT_COST;
      } else {
        continue;
      }

      const end = start + length;
      const raw = text.slice(start, end);
      const candidate: Path = {
        score,
        pieces: [
          ...base.pieces,
          { known: known !== null, text: known && known !== piece ? caseLike(raw, known) : raw },
        ],
        knownWords: base.knownWords + (known ? 1 : 0),
        knownLetters: base.knownLetters + (known ? length : 0),
        lastKnown: known !== null,
      };

      const current = best[end];
      const better =
        !current ||
        score > current.score + 1e-9 ||
        (Math.abs(score - current.score) <= 1e-9 &&
          candidate.pieces.length < current.pieces.length);
      if (better) best[end] = candidate;
    }
  }

  const join = (candidate: Path): string => candidate.pieces.map((piece) => piece.text).join(" ");

  const path = best[n];
  if (path && path.pieces.length >= 2) {
    const enough =
      path.knownWords >= MIN_KNOWN_WORDS &&
      path.knownLetters >= MIN_KNOWN_LETTERS &&
      path.knownLetters / n >= MIN_KNOWN_RATIO;
    if (enough) return join(path);
  }

  // A bank cuts the payee to a fixed width: "URBANCLAPTECHNOLOGIESI" is
  // "…IN", "GROFERSC" is "GROFERS…", "SWIGGYP" is "SWIGGY…". When every
  // letter before the last one or two is already a known word, those letters are
  // the cut, not a word, so they are dropped and the rest is split. A tail that
  // is itself a word ("LOUNGEONEAI") was already taken by the segmenter above.
  for (const drop of [1, 2]) {
    const head = n - drop;
    if (head < MIN_KNOWN_LETTERS) continue;
    const headPath = best[head];
    if (!headPath || headPath.pieces.length === 0) continue;
    // knownLetters === head means nothing in the head is unexplained.
    if (headPath.knownLetters !== head) continue;
    if (headPath.knownWords >= MIN_KNOWN_WORDS) return join(headPath);
    const only = headPath.pieces[0];
    if (headPath.pieces.length === 1 && only?.known && head >= MIN_BRAND_LETTERS) {
      return join(headPath);
    }
  }

  return value;
}

/** True when a value is a single run of letters long enough to split. */
export function isGluedMerchantName(value: string | null): boolean {
  if (!value) return false;
  if (value.length < MIN_LENGTH || value.length > 48) return false;
  return !isDelimited(value) && !WORDS.has(value.toLowerCase());
}
