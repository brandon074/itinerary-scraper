/**
 * Port city → IANA timezone mapping.
 *
 * CruiseMapper displays times in each port's local timezone, while the DB
 * stores everything in UTC.  This mapping lets the diff tool convert DB
 * datetimes to the correct local timezone before comparison.
 *
 * Keys are lowercase city names (first comma segment of the full port name,
 * with parenthetical qualifiers stripped, matching the normalisation used
 * throughout the codebase).
 */

const PORT_TIMEZONES = new Map<string, string>([
  // ─── US East Coast ───────────────────────────────────────────────
  ["miami", "America/New_York"],
  ["fort lauderdale", "America/New_York"],
  ["port canaveral", "America/New_York"],
  ["jacksonville", "America/New_York"],
  ["charleston", "America/New_York"],
  ["norfolk", "America/New_York"],
  ["norfolk va", "America/New_York"],
  ["baltimore", "America/New_York"],
  ["new york", "America/New_York"],
  ["new york city", "America/New_York"],
  ["manhattan", "America/New_York"],
  ["tampa", "America/New_York"],
  ["cape liberty", "America/New_York"],
  ["bayonne", "America/New_York"],
  ["portland", "America/New_York"],
  ["boston", "America/New_York"],
  ["key west", "America/New_York"],
  ["orlando", "America/New_York"],
  ["philadelphia", "America/New_York"],
  ["bar harbor", "America/New_York"],
  ["eastport me", "America/New_York"],
  ["eastport", "America/New_York"],
  ["newport ri", "America/New_York"],
  ["kodiak", "America/Anchorage"],
  ["saguenay", "America/Toronto"],

  // ─── US Gulf Coast ──────────────────────────────────────────────
  ["galveston", "America/Chicago"],
  ["new orleans", "America/Chicago"],
  ["mobile", "America/Chicago"],

  // ─── US West Coast ──────────────────────────────────────────────
  ["long beach", "America/Los_Angeles"],
  ["los angeles", "America/Los_Angeles"],
  ["san francisco", "America/Los_Angeles"],
  ["san pedro", "America/Los_Angeles"],
  ["seattle", "America/Los_Angeles"],
  ["san diego", "America/Los_Angeles"],
  ["catalina island", "America/Los_Angeles"],
  ["astoria", "America/Los_Angeles"],

  // ─── Hawaii ─────────────────────────────────────────────────────
  ["honolulu", "Pacific/Honolulu"],
  ["kahului", "Pacific/Honolulu"],
  ["nawiliwili", "Pacific/Honolulu"],
  ["hilo", "Pacific/Honolulu"],
  ["kailua-kona", "Pacific/Honolulu"],
  ["kona", "Pacific/Honolulu"],

  // ─── Alaska ─────────────────────────────────────────────────────
  ["juneau", "America/Anchorage"],
  ["anchorage", "America/Anchorage"],
  ["fairbanks", "America/Anchorage"],
  ["homer", "America/Anchorage"],
  ["ketchikan", "America/Sitka"],
  ["skagway", "America/Anchorage"],
  ["sitka", "America/Sitka"],
  ["seward", "America/Anchorage"],
  ["haines", "America/Anchorage"],
  ["icy strait point", "America/Anchorage"],
  ["glacier bay", "America/Anchorage"],
  ["hubbard glacier", "America/Anchorage"],
  ["kodiak island", "America/Anchorage"],
  ["whittier", "America/Anchorage"],
  ["tracy arm fjord", "America/Anchorage"],
  ["cruise tracy arm fjord", "America/Anchorage"],
  ["holkham bay", "America/Anchorage"],
  ["baranof island", "America/Sitka"],
  ["chatham strait alaska", "America/Sitka"],
  ["chichagof island", "America/Sitka"],
  ["frederick sound alaska", "America/Sitka"],
  ["inian islands alaska", "America/Anchorage"],
  ["misty fjords", "America/Sitka"],
  ["petersburg ak", "America/Sitka"],
  ["sumner strait alaska", "America/Sitka"],
  ["wrangell ak", "America/Sitka"],
  ["wrangell narrows alaska", "America/Sitka"],

  // ─── Caribbean ──────────────────────────────────────────────────
  ["nassau", "America/Nassau"],
  ["grand bahama island", "America/Nassau"],
  ["celebration key", "America/Nassau"],
  ["half moon cay", "America/Nassau"],
  ["princess cays", "America/Nassau"],
  ["freeport", "America/Nassau"],
  ["bimini", "America/Nassau"],
  ["great stirrup cay", "America/Nassau"],
  ["grand turk island", "America/Grand_Turk"],
  ["grand turk", "America/Grand_Turk"],
  ["amber cove", "America/Santo_Domingo"],
  ["la romana", "America/Santo_Domingo"],
  ["puerto plata", "America/Santo_Domingo"],
  ["cabo rojo", "America/Santo_Domingo"],
  ["cayo levantado", "America/Santo_Domingo"],
  ["samana", "America/Santo_Domingo"],
  ["san juan", "America/Puerto_Rico"],
  ["charlotte amalie", "America/Virgin"],
  ["st. thomas", "America/Virgin"],
  ["st. croix", "America/Virgin"],
  ["st croix island usvi", "America/Virgin"],
  ["st. maarten", "America/Curacao"],
  ["philipsburg", "America/Curacao"],
  ["basseterre", "America/Guadeloupe"],
  ["st. kitts", "America/Guadeloupe"],
  ["antigua", "America/Antigua"],
  ["st. john's", "America/Antigua"], // Antigua capital
  ["bridgetown", "America/Barbados"],
  ["barbados", "America/Barbados"],
  ["castries", "America/Martinique"],
  ["st. lucia", "America/Martinique"],
  ["roseau", "America/Dominica"],
  ["grenada", "America/Grenada"],
  ["dominica", "America/Dominica"],
  ["st. george's", "America/Grenada"],
  ["oranjestad", "America/Aruba"],
  ["aruba", "America/Aruba"],
  ["willemstad", "America/Curacao"],
  ["curacao", "America/Curacao"],
  ["kralendijk", "America/Curacao"],
  ["bonaire", "America/Curacao"],
  ["grand cayman", "America/Cayman"],
  ["george town", "America/Cayman"],
  ["montego bay", "America/Jamaica"],
  ["falmouth", "America/Jamaica"],
  ["ocho rios", "America/Jamaica"],
  ["labadee", "America/Port-au-Prince"],
  ["tortola", "America/Virgin"],
  ["tortola island bvi", "America/Virgin"],
  ["road town", "America/Virgin"],
  ["st thomas", "America/Virgin"],
  ["st thomas island usvi", "America/Virgin"],

  // ─── Mexico (Caribbean side) ────────────────────────────────────
  ["cozumel", "America/Cancun"],
  ["costa maya", "America/Cancun"],
  ["progreso", "America/Merida"],
  ["playa del carmen", "America/Cancun"],

  // ─── Mexico (Pacific side) ──────────────────────────────────────
  ["cabo san lucas", "America/Mazatlan"],
  ["mazatlan", "America/Mazatlan"],
  ["mazatlán", "America/Mazatlan"],
  ["puerto vallarta", "America/Mexico_City"],
  ["ensenada", "America/Tijuana"],
  ["la paz", "America/Mazatlan"],
  ["acapulco", "America/Mexico_City"],
  ["huatulco", "America/Mexico_City"],
  ["manzanillo", "America/Mexico_City"],
  ["guaymas", "America/Hermosillo"],
  ["loreto", "America/Mazatlan"],
  ["baja california sur coast", "America/Mazatlan"],
  ["hull canal mexico", "America/Mazatlan"],
  ["isla magdalena mexico", "America/Mazatlan"],
  ["rehusa channel mexico", "America/Mazatlan"],
  ["san ignacio lagoon mexico", "America/Mazatlan"],
  ["cabo pulmo beach resort", "America/Mazatlan"],
  ["isla del carmen mexico", "America/Mazatlan"],
  ["isla rasa mexico", "America/Mazatlan"],
  ["isla san esteban mexico", "America/Mazatlan"],
  ["isla san jose mexico", "America/Mazatlan"],
  ["los islotes mexico", "America/Mazatlan"],
  ["santa rosalia", "America/Mazatlan"],

  // ─── Central America ────────────────────────────────────────────
  ["roatan", "America/Tegucigalpa"],
  ["roatán", "America/Tegucigalpa"],
  ["roatan island", "America/Tegucigalpa"],
  ["mahogany bay", "America/Tegucigalpa"], // Mahogany Bay is on Roatan
  ["belize city", "America/Belize"],
  ["belize", "America/Belize"],
  ["harvest caye", "America/Belize"],
  ["colon", "America/Panama"],
  ["colón", "America/Panama"],
  ["cartagena", "America/Bogota"],
  ["puerto limon", "America/Costa_Rica"],
  ["limon", "America/Costa_Rica"],
  ["puntarenas", "America/Costa_Rica"],
  ["puerto caldera", "America/Costa_Rica"],
  ["santo tomas de castilla", "America/Guatemala"],
  ["puerto quetzal", "America/Guatemala"],
  ["acajutla", "America/El_Salvador"],
  ["curu wildlife reserve", "America/Costa_Rica"],
  ["golfo dulce", "America/Costa_Rica"],
  ["herradura", "America/Costa_Rica"],
  ["playa cuajiniquil", "America/Costa_Rica"],
  ["tortuga island costa rica", "America/Costa_Rica"],
  ["guayaquil", "America/Guayaquil"],
  ["quito", "America/Guayaquil"],

  // ─── Panama Canal ───────────────────────────────────────────────
  ["panama canal - enter at cristobal", "America/Panama"],
  ["panama canal - exit at balboa", "America/Panama"],
  ["panama canal transit", "America/Panama"],
  ["panama canal", "America/Panama"],
  ["panama city", "America/Panama"],
  ["panama canal - gatun yacht club", "America/Panama"],
  ["coiba island panama", "America/Panama"],

  // ─── South America ──────────────────────────────────────────────
  ["buenos aires", "America/Argentina/Buenos_Aires"],
  ["rio de janeiro", "America/Sao_Paulo"],
  ["santiago", "America/Santiago"],
  ["valparaiso", "America/Santiago"],
  ["callao", "America/Lima"],
  ["callao-lima", "America/Lima"],
  ["salaverry", "America/Lima"],
  ["manta", "America/Guayaquil"],
  ["santa marta", "America/Bogota"],
  ["balneario camboriu", "America/Sao_Paulo"],
  ["buzios", "America/Sao_Paulo"],
  ["ilha grande", "America/Sao_Paulo"],
  ["ilhabela", "America/Sao_Paulo"],
  ["ilheus", "America/Bahia"],
  ["maceio", "America/Maceio"],
  ["montevideo", "America/Montevideo"],
  ["punta del este", "America/Montevideo"],
  ["salvador de bahia", "America/Bahia"],
  ["santos", "America/Sao_Paulo"],
  ["floreana island", "Pacific/Galapagos"],
  ["española island", "Pacific/Galapagos"],
  ["espanola island", "Pacific/Galapagos"],
  ["fernandina island", "Pacific/Galapagos"],
  ["genovesa island", "Pacific/Galapagos"],
  ["isabela island", "Pacific/Galapagos"],
  ["north seymour island", "Pacific/Galapagos"],
  ["san cristobal island", "Pacific/Galapagos"],
  ["santa cruz island", "Pacific/Galapagos"],
  ["santa fe island", "Pacific/Galapagos"],
  ["south plaza island", "Pacific/Galapagos"],
  ["baltra island", "Pacific/Galapagos"],
  ["chinese hat island", "Pacific/Galapagos"],

  // ─── Canada (East) ──────────────────────────────────────────────
  ["saint john", "America/Moncton"],
  ["halifax", "America/Halifax"],
  ["charlottetown", "America/Halifax"],
  ["corner brook", "America/St_Johns"],
  ["quebec city", "America/Toronto"],
  ["québec city", "America/Toronto"],
  ["montreal", "America/Toronto"],
  ["prince edward island", "America/Halifax"],
  ["st anthony nl", "America/St_Johns"],
  ["st. anthony", "America/St_Johns"],

  // ─── Canada (West) ──────────────────────────────────────────────
  ["vancouver", "America/Vancouver"],
  ["victoria", "America/Vancouver"],
  ["victoria b.c.", "America/Vancouver"],
  ["prince rupert", "America/Vancouver"],
  ["seymour narrows", "America/Vancouver"],
  ["alert bay bc", "America/Vancouver"],
  ["gulf islands canada", "America/Vancouver"],
  ["haida gwaii islands", "America/Vancouver"],
  ["johnstone strait canada", "America/Vancouver"],
  ["inside passage", "America/Vancouver"],

  // ─── Bermuda ────────────────────────────────────────────────────
  ["bermuda", "Atlantic/Bermuda"],
  ["king's wharf", "Atlantic/Bermuda"],
  ["kings wharf", "Atlantic/Bermuda"],
  ["royal naval dockyard", "Atlantic/Bermuda"],

  // ─── UK / Ireland ───────────────────────────────────────────────
  ["southampton", "Europe/London"],
  ["dover", "Europe/London"],
  ["dublin", "Europe/Dublin"],
  ["dun laoghaire", "Europe/Dublin"],
  ["waterford", "Europe/Dublin"],
  ["cobh", "Europe/Dublin"],
  ["ringaskiddy", "Europe/Dublin"],
  ["isle of man", "Europe/London"],
  ["belfast", "Europe/London"],
  ["edinburgh", "Europe/London"],
  ["greenock", "Europe/London"],
  ["liverpool", "Europe/London"],
  ["tilbury", "Europe/London"],
  ["newhaven", "Europe/London"],
  ["invergordon", "Europe/London"],
  ["kirkwall", "Europe/London"],
  ["portree", "Europe/London"],
  ["isle of skye", "Europe/London"],
  ["aberdeen", "Europe/London"],
  ["blasket islands ireland", "Europe/Dublin"],
  ["cobh-cork", "Europe/Dublin"],
  ["dingle", "Europe/Dublin"],
  ["fowey", "Europe/London"],
  ["holyhead", "Europe/London"],
  ["isle of iona", "Europe/London"],
  ["isle of staffa", "Europe/London"],
  ["loch ewe", "Europe/London"],
  ["newcastle upon tyne", "Europe/London"],
  ["penzance", "Europe/London"],
  ["portsmouth uk", "Europe/London"],
  ["rathlin island", "Europe/London"],
  ["shetland islands scotland", "Europe/London"],
  ["stornoway", "Europe/London"],
  ["south queensferry", "Europe/London"],
  ["tyne", "Europe/London"],

  // ─── Northern Europe ────────────────────────────────────────────
  ["amsterdam", "Europe/Amsterdam"],
  ["rotterdam", "Europe/Amsterdam"],
  ["ijmuiden", "Europe/Amsterdam"],
  ["le havre", "Europe/Paris"],
  ["hamburg", "Europe/Berlin"],
  ["aarhus", "Europe/Copenhagen"],
  ["kiel", "Europe/Berlin"],
  ["warnemunde", "Europe/Berlin"],
  ["warnemünde", "Europe/Berlin"],
  ["rostock", "Europe/Berlin"],
  ["zeebrugge", "Europe/Brussels"],
  ["copenhagen", "Europe/Copenhagen"],
  ["stockholm", "Europe/Stockholm"],
  ["nynashamn", "Europe/Stockholm"],
  ["nynäshamn", "Europe/Stockholm"],
  ["visby", "Europe/Stockholm"],
  ["oslo", "Europe/Oslo"],
  ["bergen", "Europe/Oslo"],
  ["maloy", "Europe/Oslo"],
  ["alesund", "Europe/Oslo"],
  ["leirvik", "Europe/Oslo"],
  ["helsinki", "Europe/Helsinki"],
  ["tallinn", "Europe/Tallinn"],
  ["riga", "Europe/Riga"],
  ["klaipeda", "Europe/Vilnius"],
  ["gdynia-gdansk", "Europe/Warsaw"],
  ["gdynia", "Europe/Warsaw"],
  ["torshavn", "Atlantic/Faroe"],
  ["lerwick", "Europe/London"],
  ["st. petersburg", "Europe/Moscow"],
  ["reykjavik", "Atlantic/Reykjavik"],
  ["akureyri", "Atlantic/Reykjavik"],
  ["isafjordur", "Atlantic/Reykjavik"],
  ["grundarfjordur", "Atlantic/Reykjavik"],
  ["djupivogur", "Atlantic/Reykjavik"],
  ["seydisfjordur", "Atlantic/Reykjavik"],
  ["nanortalik", "America/Godthab"],
  ["qaqortoq", "America/Godthab"],
  ["kavala", "Europe/Athens"],
  ["ancona", "Europe/Rome"],
  ["casablanca", "Africa/Casablanca"],
  ["porto-leixoes", "Europe/Lisbon"],
  ["leixoes", "Europe/Lisbon"],
  ["tangier", "Africa/Casablanca"],
  ["bremen", "Europe/Berlin"],
  ["harlingen", "Europe/Amsterdam"],
  ["heligoland island germany", "Europe/Berlin"],
  ["koster islands sweden", "Europe/Stockholm"],
  ["ostend", "Europe/Brussels"],
  ["skagen", "Europe/Copenhagen"],
  ["flam", "Europe/Oslo"],
  ["haugesund", "Europe/Oslo"],
  ["hellesylt", "Europe/Oslo"],
  ["kristiansand", "Europe/Oslo"],
  ["loen", "Europe/Oslo"],
  ["lofoten islands", "Europe/Oslo"],
  ["mandal", "Europe/Oslo"],
  ["olden", "Europe/Oslo"],
  ["sandnes", "Europe/Oslo"],
  ["senja island", "Europe/Oslo"],
  ["soroya island norway", "Europe/Oslo"],
  ["stavanger", "Europe/Oslo"],
  ["tromso", "Europe/Oslo"],
  ["bjornoya-bear island", "Arctic/Longyearbyen"],
  ["longyearbyen", "Arctic/Longyearbyen"],
  ["svalbard islands", "Arctic/Longyearbyen"],

  // ─── Iberian Peninsula ──────────────────────────────────────────
  ["lisbon", "Europe/Lisbon"],
  ["london", "Europe/London"],
  ["oporto", "Europe/Lisbon"],
  ["porto", "Europe/Lisbon"],
  ["portimao", "Europe/Lisbon"],
  ["cadiz", "Europe/Madrid"],
  ["malaga", "Europe/Madrid"],
  ["alicante", "Europe/Madrid"],
  ["barcelona", "Europe/Madrid"],
  ["madrid", "Europe/Madrid"],
  ["seville", "Europe/Madrid"],
  ["la coruña", "Europe/Madrid"],
  ["gijón", "Europe/Madrid"],
  ["málaga", "Europe/Madrid"],
  ["portimão", "Europe/Lisbon"],
  ["leixões", "Europe/Lisbon"],
  ["palma de mallorca", "Europe/Madrid"],
  ["vigo", "Europe/Madrid"],
  ["bilbao", "Europe/Madrid"],
  ["la coruna", "Europe/Madrid"],
  ["tarragona", "Europe/Madrid"],
  ["motril", "Europe/Madrid"],
  ["ibiza", "Europe/Madrid"],
  ["valencia", "Europe/Madrid"],
  ["gijon", "Europe/Madrid"],
  ["gibraltar", "Europe/Gibraltar"],

  // ─── Atlantic Islands ───────────────────────────────────────────
  ["ponta delgada", "Atlantic/Azores"],
  ["horta azores", "Atlantic/Azores"],
  ["horta", "Atlantic/Azores"],
  ["funchal", "Atlantic/Madeira"],
  ["tenerife", "Atlantic/Canary"],
  ["las palmas", "Atlantic/Canary"],
  ["santa cruz de tenerife", "Atlantic/Canary"],
  ["arrecife", "Atlantic/Canary"],
  ["puerto del rosario", "Atlantic/Canary"],
  ["santa cruz de la palma", "Atlantic/Canary"],
  ["desertas islands madeira", "Atlantic/Madeira"],
  ["fogo island", "Atlantic/Cape_Verde"],
  ["praia", "Atlantic/Cape_Verde"],
  ["angra do heroismo", "Atlantic/Azores"],
  ["pico island azores", "Atlantic/Azores"],
  ["santa maria island azores", "Atlantic/Azores"],
  ["sao jorge island azores", "Atlantic/Azores"],
  ["san sebastian de la gomera", "Atlantic/Canary"],

  // ─── Mediterranean ──────────────────────────────────────────────
  ["marseille", "Europe/Paris"],
  ["marseilles", "Europe/Paris"],
  ["nice", "Europe/Paris"],
  ["villefranche", "Europe/Paris"],
  ["cannes", "Europe/Paris"],
  ["le verdon", "Europe/Paris"],
  ["le verdon-sur-mer", "Europe/Paris"],
  ["civitavecchia", "Europe/Rome"],
  ["rome", "Europe/Rome"],
  ["olympia", "Europe/Athens"],
  ["naples", "Europe/Rome"],
  ["venice", "Europe/Rome"],
  ["genoa", "Europe/Rome"],
  ["livorno", "Europe/Rome"],
  ["ravenna", "Europe/Rome"],
  ["trieste", "Europe/Rome"],
  ["bari", "Europe/Rome"],
  ["brindisi", "Europe/Rome"],
  ["cagliari", "Europe/Rome"],
  ["la spezia", "Europe/Rome"],
  ["messina", "Europe/Rome"],
  ["palermo", "Europe/Rome"],
  ["catania", "Europe/Rome"],
  ["salerno", "Europe/Rome"],
  ["dubrovnik", "Europe/Zagreb"],
  ["rijeka", "Europe/Zagreb"],
  ["split", "Europe/Zagreb"],
  ["hvar", "Europe/Zagreb"],
  ["zadar", "Europe/Zagreb"],
  ["kotor", "Europe/Belgrade"],
  ["bar", "Europe/Podgorica"],
  ["sarande", "Europe/Tirane"],
  ["koper", "Europe/Ljubljana"],
  ["syros island", "Europe/Athens"],
  ["kefalonia island", "Europe/Athens"],
  ["corinth canal", "Europe/Athens"],
  ["itea", "Europe/Athens"],
  ["marmaris", "Europe/Istanbul"],
  ["port mahon", "Europe/Madrid"],
  ["ciutadella", "Europe/Madrid"],
  ["siracusa", "Europe/Rome"],
  ["giardini naxos-taormina", "Europe/Rome"],
  ["golfo aranci", "Europe/Rome"],
  ["lipari island", "Europe/Rome"],
  ["olbia", "Europe/Rome"],
  ["bonifacio", "Europe/Paris"],
  ["la rochelle", "Europe/Paris"],
  ["brest", "Europe/Paris"],
  ["cherbourg", "Europe/Paris"],
  ["douarnenez", "Europe/Paris"],
  ["piraeus", "Europe/Athens"],
  ["athens", "Europe/Athens"],
  ["santorini", "Europe/Athens"],
  ["mykonos", "Europe/Athens"],
  ["rhodes", "Europe/Athens"],
  ["heraklion", "Europe/Athens"],
  ["iraklion", "Europe/Athens"],
  ["argostoli", "Europe/Athens"],
  ["corfu", "Europe/Athens"],
  ["katakolon", "Europe/Athens"],
  ["thessaloniki", "Europe/Athens"],
  ["kusadasi", "Europe/Istanbul"],
  ["istanbul", "Europe/Istanbul"],
  ["izmir", "Europe/Istanbul"],
  ["bodrum", "Europe/Istanbul"],
  ["valletta", "Europe/Malta"],
  ["malta", "Europe/Malta"],
  ["la goulette", "Africa/Tunis"],
  ["melilla", "Africa/Ceuta"],
  ["melillia", "Africa/Ceuta"],

  // ─── Australia ──────────────────────────────────────────────────
  // Note: "sydney" is ambiguous — but bare "Sydney" defaults to Australia
  // since it's far more common for cruise lines. Nova Scotia handled via
  // full-name overrides.
  ["sydney", "Australia/Sydney"],
  ["melbourne", "Australia/Melbourne"],
  ["brisbane", "Australia/Brisbane"],
  ["airlie beach", "Australia/Brisbane"],
  ["cairns", "Australia/Brisbane"],
  ["moreton island", "Australia/Brisbane"],
  ["willis island", "Australia/Brisbane"],
  ["fremantle", "Australia/Perth"],
  ["adelaide", "Australia/Adelaide"],
  ["kangaroo island", "Australia/Adelaide"],
  ["newcastle nsw", "Australia/Sydney"],
  ["hobart", "Australia/Hobart"],
  ["darwin", "Australia/Darwin"],
  ["burnie", "Australia/Hobart"],
  ["eden", "Australia/Sydney"],
  ["port douglas", "Australia/Brisbane"],
  ["port arthur", "Australia/Hobart"],
  ["channel islands california", "America/Los_Angeles"],
  ["bonneville dam", "America/Los_Angeles"],
  ["columbia river gorge", "America/Los_Angeles"],
  ["clarkston wa", "America/Los_Angeles"],
  ["burbank wa", "America/Los_Angeles"],
  ["the dalles or", "America/Los_Angeles"],

  // ─── New Zealand ────────────────────────────────────────────────
  ["auckland", "Pacific/Auckland"],
  ["timaru", "Pacific/Auckland"],
  ["tauranga", "Pacific/Auckland"],
  ["napier", "Pacific/Auckland"],
  ["wellington", "Pacific/Auckland"],
  ["dunedin", "Pacific/Auckland"],
  ["port chalmers", "Pacific/Auckland"],
  ["fiordland", "Pacific/Auckland"],
  ["milford sound", "Pacific/Auckland"],
  ["christchurch", "Pacific/Auckland"],
  ["bay of islands", "Pacific/Auckland"],
  ["picton", "Pacific/Auckland"],
  ["lyttelton", "Pacific/Auckland"],
  ["doubtful sound", "Pacific/Auckland"],
  ["dusky sound", "Pacific/Auckland"],

  // ─── South Pacific ──────────────────────────────────────────────
  ["port vila", "Pacific/Efate"],
  ["vila", "Pacific/Efate"],
  ["santo", "Pacific/Efate"],
  ["mystery island", "Pacific/Efate"],
  ["noumea", "Pacific/Noumea"],
  ["nouméa", "Pacific/Noumea"],
  ["denarau", "Pacific/Fiji"],
  ["lifou", "Pacific/Noumea"],
  ["suva", "Pacific/Fiji"],
  ["lautoka", "Pacific/Fiji"],
  ["dravuni island", "Pacific/Fiji"],
  ["dravuni", "Pacific/Fiji"],
  ["savusavu", "Pacific/Fiji"],
  ["port denarau", "Pacific/Fiji"],
  ["papeete", "Pacific/Tahiti"],
  ["bora bora", "Pacific/Tahiti"],
  ["moorea", "Pacific/Tahiti"],
  ["raiatea", "Pacific/Tahiti"],
  ["apia", "Pacific/Apia"],
  ["pago pago", "Pacific/Pago_Pago"],
  ["rarotonga", "Pacific/Rarotonga"],
  ["aitutaki", "Pacific/Rarotonga"],

  // ─── Asia ───────────────────────────────────────────────────────
  ["singapore", "Asia/Singapore"],
  ["hong kong", "Asia/Hong_Kong"],
  ["tokyo", "Asia/Tokyo"],
  ["kyoto", "Asia/Tokyo"],
  ["aomori city", "Asia/Tokyo"],
  ["aomori", "Asia/Tokyo"],
  ["akita city", "Asia/Tokyo"],
  ["akita", "Asia/Tokyo"],
  ["hakodate", "Asia/Tokyo"],
  ["kanazawa", "Asia/Tokyo"],
  ["kochi city", "Asia/Tokyo"],
  ["kochi", "Asia/Tokyo"],
  ["miyakojima island", "Asia/Tokyo"],
  ["nagoya", "Asia/Tokyo"],
  ["sakaiminato-matsue", "Asia/Tokyo"],
  ["sakaiminato", "Asia/Tokyo"],
  ["sakata", "Asia/Tokyo"],
  ["sapporo-otaru", "Asia/Tokyo"],
  ["otaru", "Asia/Tokyo"],
  ["sendai", "Asia/Tokyo"],
  ["shimizu", "Asia/Tokyo"],
  ["yokohama", "Asia/Tokyo"],
  ["kobe-osaka", "Asia/Tokyo"],
  ["kobe", "Asia/Tokyo"],
  ["osaka", "Asia/Tokyo"],
  ["kanmon strait", "Asia/Tokyo"],
  ["hiroshima city", "Asia/Tokyo"],
  ["hiroshima", "Asia/Tokyo"],
  ["kagoshima city", "Asia/Tokyo"],
  ["kagoshima", "Asia/Tokyo"],
  ["nagasaki city", "Asia/Tokyo"],
  ["nagasaki", "Asia/Tokyo"],
  ["sasebo", "Asia/Tokyo"],
  ["yatsushiro-kumamoto city", "Asia/Tokyo"],
  ["busan", "Asia/Seoul"],
  ["incheon", "Asia/Seoul"],
  ["seoul", "Asia/Seoul"],
  ["jeju island", "Asia/Seoul"],
  ["jeju", "Asia/Seoul"],
  ["shanghai", "Asia/Shanghai"],
  ["keelung", "Asia/Taipei"],
  ["taipei", "Asia/Taipei"],
  ["ho chi minh city", "Asia/Ho_Chi_Minh"],
  ["saigon", "Asia/Ho_Chi_Minh"],
  ["da nang", "Asia/Ho_Chi_Minh"],
  ["halong bay", "Asia/Ho_Chi_Minh"],
  ["phu my", "Asia/Ho_Chi_Minh"],
  ["bangkok", "Asia/Bangkok"],
  ["laem chabang", "Asia/Bangkok"],
  ["ko samui", "Asia/Bangkok"],
  ["koh samui", "Asia/Bangkok"],
  ["phuket", "Asia/Bangkok"],
  ["langkawi", "Asia/Kuala_Lumpur"],
  ["penang", "Asia/Kuala_Lumpur"],
  ["port klang", "Asia/Kuala_Lumpur"],
  ["klang", "Asia/Kuala_Lumpur"],
  ["kota kinabalu", "Asia/Kuala_Lumpur"],
  ["muara", "Asia/Brunei"],
  ["bandar seri begawan", "Asia/Brunei"],
  ["coron", "Asia/Manila"],
  ["boracay", "Asia/Manila"],
  ["chan may", "Asia/Ho_Chi_Minh"],
  ["boracay island philippines", "Asia/Manila"],
  ["busuanga island philippines", "Asia/Manila"],
  ["puerto princesa", "Asia/Manila"],
  ["mumbai", "Asia/Kolkata"],
  ["dubai", "Asia/Dubai"],
  ["abu dhabi", "Asia/Dubai"],
  ["sir bani yas island", "Asia/Dubai"],
  ["muscat", "Asia/Muscat"],
  ["aqaba", "Asia/Amman"],
  ["jeddah", "Asia/Riyadh"],
  ["doha qatar", "Asia/Qatar"],
  ["doha", "Asia/Qatar"],
  ["mina salman-manama", "Asia/Bahrain"],

  // ─── Indian Ocean ──────────────────────────────────────────────
  ["male", "Indian/Maldives"],
  ["malé", "Indian/Maldives"],
  ["port victoria (mahe)", "Indian/Mahe"],
  ["port victoria", "Indian/Mahe"],
  ["mahe island seychelles", "Indian/Mahe"],
  ["la digue", "Indian/Mahe"],
  ["nosy be/nosy komba", "Indian/Antananarivo"],
  ["nosy be", "Indian/Antananarivo"],
  ["antsiranana", "Indian/Antananarivo"],
  ["port louis", "Indian/Mauritius"],
  ["pointe des galets", "Indian/Reunion"],
  ["saint-denis", "Indian/Reunion"],
  ["lembar", "Asia/Makassar"],
  ["benoa", "Asia/Makassar"],
  ["champagne bay", "Pacific/Efate"],

  // ─── Africa ─────────────────────────────────────────────────────
  ["cape town", "Africa/Johannesburg"],
  ["durban", "Africa/Johannesburg"],
  ["port elizabeth", "Africa/Johannesburg"],
  ["mossel bay", "Africa/Johannesburg"],
  ["walvis bay", "Africa/Windhoek"],
  ["luanda", "Africa/Luanda"],
  ["abidjan", "Africa/Abidjan"],
  ["dakar", "Africa/Dakar"],
  ["sao tome", "Africa/Sao_Tome"],
  ["maputo", "Africa/Maputo"],
  ["pomene", "Africa/Maputo"],
  ["portuguese island", "Africa/Maputo"],
  ["mindelo", "Atlantic/Cape_Verde"],
  ["takoradi", "Africa/Accra"],
  ["agadir", "Africa/Casablanca"],
  ["port said", "Africa/Cairo"],
  ["limassol", "Asia/Nicosia"],
  ["alexandria", "Africa/Cairo"],
  ["suez canal", "Africa/Cairo"],
  ["sokhna", "Africa/Cairo"],
  ["safaga", "Africa/Cairo"],
  ["sharm el sheikh", "Africa/Cairo"],

  // ─── Private Island / Branded Destinations ───────────────────────
  ["msc ocean cay", "America/Nassau"],
  ["fort-de-france", "America/Martinique"],
  ["martinique", "America/Martinique"],
  ["pointe-a-pitre", "America/Guadeloupe"],
  ["curaçao", "America/Curacao"],
  ["limón", "America/Costa_Rica"],
  ["saint vincent island", "America/St_Vincent"],
  ["kingstown", "America/St_Vincent"],

  // ─── Dry Dock / Special ─────────────────────────────────────────
  ["dry dock (cadiz)", "Europe/Madrid"],
  ["dry dock (freeport yard)", "America/Nassau"],
]);

/**
 * Special full-name entries for ambiguous cities (e.g. "Sydney" = AU vs NS).
 * Checked first; keys are lowercase full port names.
 */
const FULL_NAME_OVERRIDES = new Map<string, string>([
  ["sydney, nova scotia", "America/Halifax"],
  ["sydney, ns", "America/Halifax"],
  ["sydney, australia", "Australia/Sydney"],
  ["sydney, new south wales", "Australia/Sydney"],
  ["sydney, nsw", "Australia/Sydney"],
  // Cartagena ambiguity (Colombia vs Spain)
  ["cartagena, colombia", "America/Bogota"],
  ["cartagena, spain", "Europe/Madrid"],
  // St. John's ambiguity (Antigua vs Newfoundland)
  ["st. john's, antigua", "America/Antigua"],
  ["st. john's, newfoundland", "America/St_Johns"],
  ["st. john's, nl", "America/St_Johns"],
  ["douglas, isle of man, uk", "Europe/London"],
  ["relaxaway, half moon cay", "America/Nassau"],
  ["newport, ri", "America/New_York"],
  ["quebec city, canada", "America/Toronto"],
  ["relaxaway, half moon cay™", "America/Nassau"],
  ["nāwiliwili, kaua`i", "Pacific/Honolulu"],
  ["newport, rhode island", "America/New_York"],
  ["portland, england", "Europe/London"],
  ["newcastle, australia", "Australia/Sydney"],
  ["douglas, isle of man", "Europe/London"],
  ["berlin (rostock), germany", "Europe/Berlin"],
  ["berlin (warnemünde), germany", "Europe/Berlin"],
  ["brussels / bruges (zeebrugge), belgium", "Europe/Brussels"],
  ["bordeaux (le verdon), france", "Europe/Paris"],
  ["colón (panama canal)", "America/Panama"],
  ["cork (cobh), ireland", "Europe/Dublin"],
  ["cork (ringaskiddy), ireland", "Europe/Dublin"],
  ["florence/pisa (livorno), italy", "Europe/Rome"],
  ["glasgow (greenock), scotland", "Europe/London"],
  ["inverness (invergordon), scotland", "Europe/London"],
  ["isla tropicale, roatan", "America/Tegucigalpa"],
  ["kyoto (kobe), japan", "Asia/Tokyo"],
  ["kyoto (osaka), japan", "Asia/Tokyo"],
  ["london (dover), united kingdom", "Europe/London"],
  ["london (southampton), united kingdom", "Europe/London"],
  ["london (tilbury), england", "Europe/London"],
  ["newcastle (tyne), england", "Europe/London"],
  ["marlborough (picton), new zealand", "Pacific/Auckland"],
  ["miyakojima (okinawa), japan", "Asia/Tokyo"],
  ["mount fuji (shimizu), japan", "Asia/Tokyo"],
  ["hanoi (ha long bay), vietnam", "Asia/Ho_Chi_Minh"],
  ["provence (marseille), france", "Europe/Paris"],
  ["palma (majorca), spain", "Europe/Madrid"],
  ["paris (le havre), france", "Europe/Paris"],
  ["punta cana (la romana), dominican republic", "America/Santo_Domingo"],
  ["roatán (bay islands), honduras", "America/Tegucigalpa"],
  ["rome (civitavecchia), italy", "Europe/Rome"],
  ["seoul (incheon), south korea", "Asia/Seoul"],
  ["seville (cadiz), spain", "Europe/Madrid"],
  ["taipei (keelung), taiwan", "Asia/Taipei"],
  ["orlando (port canaveral), florida", "America/New_York"],
]);

const DEFAULT_TIMEZONE = "America/New_York";

/** Pre-compiled word-boundary regexes for each PORT_TIMEZONES key (lazy init). */
let precompiledPatterns: Array<{ key: string; tz: string; re: RegExp }> | null = null;

function getPrecompiledPatterns(): Array<{ key: string; tz: string; re: RegExp }> {
  if (!precompiledPatterns) {
    precompiledPatterns = [];
    for (const [key, tz] of PORT_TIMEZONES) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      precompiledPatterns.push({ key, tz, re: new RegExp(`\\b${escaped}\\b`) });
    }
  }
  return precompiledPatterns;
}

/** Set of port names we've already warned about (avoid spamming). */
const warned = new Set<string>();

/**
 * Normalise a port name for timezone lookup.
 *
 * 1. Lowercase + trim
 * 2. Strip parenthetical qualifiers: "Port Canaveral (Orlando)" → "Port Canaveral"
 * 3. Take the first comma segment: "Galveston, TX" → "Galveston"
 */
function normalizeForLookup(portName: string): string {
  return portName
    .toLowerCase()
    .replace(/\s*\(.*?\)/g, "") // strip (Orlando), (Los Angeles), etc.
    .split(",")[0]
    .trim();
}

/**
 * Try progressively looser normalisations of a port name against PORT_TIMEZONES.
 *
 * CruiseMapper uses verbose names like "Puerto Plata-Amber Cove, Dominicana" or
 * "St Thomas Island USVI, Charlotte Amalie, US Virgin Islands".  The base
 * normalisation only takes the first comma segment ("puerto plata-amber cove"),
 * which may not match the map.  This function tries:
 *
 *   1. The full first-comma-segment (already attempted by caller)
 *   2. First hyphen segment of that → "puerto plata"
 *   3. Each word-boundary prefix (longest first) → "st thomas island", "st thomas"
 *   4. Known keyword extraction (e.g. "road town" from "tortola island bvi")
 *
 * Returns the matching timezone or null if nothing found.
 */
function tryLooseMatch(city: string): string | null {
  // 2. Try first hyphen segment: "puerto plata-amber cove" → "puerto plata"
  if (city.includes("-")) {
    const hyphenPart = city.split("-")[0].trim();
    const tz = PORT_TIMEZONES.get(hyphenPart);
    if (tz) return tz;
  }

  // 3. Try progressively shorter word prefixes (skip single words, that's too aggressive)
  const words = city.split(/\s+/);
  for (let len = words.length - 1; len >= 2; len--) {
    const prefix = words.slice(0, len).join(" ");
    const tz = PORT_TIMEZONES.get(prefix);
    if (tz) return tz;
  }

  // 4. Try matching any known map key that appears as a substring of the city
  // e.g. city = "tortola island bvi" should match "tortola"
  // Uses pre-compiled regexes to avoid recompiling on every call.
  for (const { tz, re } of getPrecompiledPatterns()) {
    if (re.test(city)) return tz;
  }

  return null;
}

/**
 * Determine the IANA timezone for a given port name.
 *
 * Accepts port names in the format used throughout the scraper:
 *   "City, Country"  or  "City, Region, Country"
 *   "Port Canaveral (Orlando), FL"
 *
 * Resolution order:
 *   1. Full-name override (for ambiguous cities like Sydney)
 *   2. City-only lookup (first comma segment, parens stripped, lowercased)
 *   3. Sea days / at-sea entries → default silently (no warning)
 *   4. Default (America/New_York) with a one-time console warning
 */
export function portTimezone(portName: string): string {
  const lower = portName.toLowerCase().trim();

  // 1. Check full-name overrides
  const fullMatch = FULL_NAME_OVERRIDES.get(lower);
  if (fullMatch) return fullMatch;

  // 2. City-only lookup — try with parens first, then without
  const cityWithParens = lower.split(",")[0].trim();
  const tzWithParens = PORT_TIMEZONES.get(cityWithParens);
  if (tzWithParens) return tzWithParens;

  const city = normalizeForLookup(portName);
  const tz = PORT_TIMEZONES.get(city);
  if (tz) return tz;

  // 3. Try looser matching (hyphen split, word prefixes, substring)
  const looseTz = tryLooseMatch(city);
  if (looseTz) return looseTz;

  // 4. Sea days / at-sea / "Fun Day" / navigational entries — timezone irrelevant, skip warning
  if (
    city.includes("at sea") ||
    city.includes("sea day") ||
    city.includes("fun day") ||
    city.includes("onboard") ||
    city.includes("international dateline") ||
    city.includes("international date line") ||
    city.includes("crossing the equator") ||
    city.includes("cross international") ||
    city.includes("endicott arm") ||
    city.includes("messina strait") ||
    city.includes("coastal cruising") ||
    city.includes("norwegian fjords cruising") ||
    city.includes("flight") ||
    city.includes("ship meetup")
    || city.startsWith("day ")
    || city.includes("arrival")
    || city.includes("transfer")
    || city.includes("return home")
    || city.includes("sightseeing")
    || city.includes("arrive hotel")
    || city.includes("city tour")
    || city.includes("check out")
    || city.includes("embarkation")
    || city.includes("departure")
    || city.includes("tour")
    || city.includes("plantation")
    || city.includes("museum")
    || city.includes("zoo")
    || city.includes("air arrival")
    || city === "denali"
    || city.includes("/")
  ) {
    return DEFAULT_TIMEZONE;
  }

  // 5. Default with warning
  if (!warned.has(city)) {
    warned.add(city);
    console.warn(
      `⚠ No timezone mapping for port "${portName}" — defaulting to ${DEFAULT_TIMEZONE}`
    );
  }
  return DEFAULT_TIMEZONE;
}
