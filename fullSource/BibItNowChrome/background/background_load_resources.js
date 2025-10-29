(function () {
	const fetchTextResource = async (resourcePath) => {
		const response = await fetch(chrome.runtime.getURL(resourcePath));
		if (!response.ok) {
			throw new Error(`Failed to fetch ${resourcePath}: ${response.status}`);
		}
		return response.text();
	};

	const decodeXmlEntities = (value) => {
		if (value == null) return "";
		return value
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&amp;/g, "&")
			.replace(/&apos;/g, "'")
			.replace(/&quot;/g, '"')
			.replace(/&#(x?[0-9a-fA-F]+);/g, (_, code) => {
				const isHex = code.startsWith("x") || code.startsWith("X");
				const parsed = parseInt(isHex ? code.slice(1) : code, isHex ? 16 : 10);
				return Number.isNaN(parsed) ? _ : String.fromCharCode(parsed);
			});
	};

	const parseAttributes = (attributeString) => {
		const attributes = {};
		const attrRegex = /([\w:-]+)="([^"]*)"/g;
		let attrMatch;
		while ((attrMatch = attrRegex.exec(attributeString)) !== null) {
			attributes[attrMatch[1]] = attrMatch[2];
		}
		return attributes;
	};

	const parseCharTable = (xmlText) => {
		const characterRegex = /<character\b([^>]*)>([\s\S]*?)<\/character>/gi;
		const latexRegex = /<latex>([\s\S]*?)<\/latex>/i;
		const mathLatexRegex = /<mathlatex>([\s\S]*?)<\/mathlatex>/i;
		const abbrevRegex = /<abbrev>([\s\S]*?)<\/abbrev>/i;
		const characters = new Map();

		let match;
		while ((match = characterRegex.exec(xmlText)) !== null) {
			const attributes = parseAttributes(match[1]);
			const id = attributes.id;
			if (id == null) continue;

			const latexMatch = match[2].match(latexRegex);
			const mathLatexMatch = match[2].match(mathLatexRegex);
			const abbrevMatch = match[2].match(abbrevRegex);

			characters.set(String(id), Object.freeze({
				mode: attributes.mode || null,
				latex: latexMatch ? decodeXmlEntities(latexMatch[1]) : "",
				mathlatex: mathLatexMatch ? decodeXmlEntities(mathLatexMatch[1]) : null,
				abbrev: abbrevMatch ? decodeXmlEntities(abbrevMatch[1]) : null,
			}));
		}

		return Object.freeze(characters);
	};

	const parseJournalAbbrevs = (xmlText) => {
		const letterRegex = /<letter\b([^>]*)>([\s\S]*?)<\/letter>/gi;
		const letters = new Map();

		let letterMatch;
		while ((letterMatch = letterRegex.exec(xmlText)) !== null) {
			const letterAttributes = parseAttributes(letterMatch[1]);
			const letterId = letterAttributes.id;
			if (letterId == null) continue;

			const journalMap = new Map();
			const journalRegex = /<journal\b([^>]*)>([\s\S]*?)<\/journal>/gi;
			let journalMatch;
			while ((journalMatch = journalRegex.exec(letterMatch[2])) !== null) {
				const journalAttributes = parseAttributes(journalMatch[1]);
				const ident = journalAttributes.ident;
				const abbrev = journalAttributes.abbrev;
				if (ident == null || abbrev == null) continue;
				journalMap.set(decodeXmlEntities(ident), decodeXmlEntities(abbrev));
			}

			letters.set(String(letterId), Object.freeze(journalMap));
		}

		return Object.freeze(letters);
	};

	const loadSpecialCharsAndOptions = async () => {
		let specialCharsText;
		try {
			specialCharsText = await fetchTextResource("nameResources/charTable.xml");
		} catch (error) {
			console.error("Failed to load charTable.xml:", error);
			return;
		}

		try {
			const parsedChars = parseCharTable(specialCharsText);
			BINData.setSpecialCharList(parsedChars);
		} catch (error) {
			console.error("Failed to parse charTable.xml:", error);
			return;
		}

		BINData.increaseBackgroundState();

		const storageRequests = [
			["generalOptions", BINData.setGeneralOptions],
			["redirectionSchemeFormatStrings", BINData.setRedirectionFormatStrings],
			["redirectionSchemes", BINData.setRedirectionSchemes],
			["citationFormats", BINData.setCitationFormats],
		];

		await Promise.all(
			storageRequests.map(async ([key, setter]) => {
				try {
					const result = await chrome.storage.local.get(key);
					const value = result?.[key];
					if (value != null) {
						setter(value, 1);
					}
				} catch (error) {
					console.error(`Failed to load ${key} from storage:`, error);
				} finally {
					BINData.increaseBackgroundState();
				}
			}),
		);
	};

	const loadDisplayOptions = async () => {
		try {
			const result = await chrome.storage.local.get("displayOptions");
			const options = result?.displayOptions;
			if (options != null) {
				BINData.setDisplayOptions(options, 1);
			}
		} catch (error) {
			console.error("Failed to load displayOptions from storage:", error);
		} finally {
			BINData.increaseBackgroundState();
		}
	};

	const loadJournalAbbreviations = async () => {
		try {
			const xmlText = await fetchTextResource("nameResources/journalAbbrevs.xml");
			const parsed = parseJournalAbbrevs(xmlText);
			BINData.setJournalAbbrevList(parsed);
			BINData.increaseBackgroundState();
		} catch (error) {
			console.error("Failed to load journalAbbrevs.xml:", error);
			BINData.increaseBackgroundState();
		}
	};

	const loadUrlSpecificAdjusters = async () => {
		try {
			const response = await fetch(chrome.runtime.getURL("nameResources/urlSpecificAdjusterList.json"));
			if (!response.ok) {
				throw new Error(`Failed to fetch nameResources/urlSpecificAdjusterList.json: ${response.status}`);
			}

			let adjusters;
			try {
				adjusters = await response.json();
			} catch (error) {
				console.error("Unable to parse urlSpecificAdjusterList.json:", error);
				adjusters = [];
			}

			if (!BINURLMatcher.checkURLList(adjusters)) {
				adjusters = [];
			}

			BINData.setUrlSpecificAdjusterList(Array.isArray(adjusters) ? adjusters : []);
			BINData.increaseBackgroundState();
		} catch (error) {
			console.error("Failed to load urlSpecificAdjusterList.json:", error);
		}
	};

	const loadPublisherInfo = async () => {
		try {
			const response = await fetch(chrome.runtime.getURL("nameResources/publisherInfo.json"));
			if (!response.ok) {
				throw new Error(`Failed to fetch nameResources/publisherInfo.json: ${response.status}`);
			}

			let data;
			try {
				data = await response.json();
			} catch (error) {
				console.error("Unable to parse publisherInfo.json:", error);
				data = [[], []];
			}

			const publisherAddresses = Array.isArray(data) && data.length >= 1 ? data[0] : [];
			const cityList = Array.isArray(data) && data.length >= 2 ? data[1] : [];
			BINData.setPublisherAddressList(publisherAddresses);
			BINData.setCityList(cityList);
			BINData.increaseBackgroundState();
		} catch (error) {
			console.error("Failed to load publisherInfo.json:", error);
		}
	};

	const loadSchemata = async () => {
		try {
			const response = await fetch(chrome.runtime.getURL("nameResources/schemata.json"));
			if (!response.ok) {
				throw new Error(`Failed to fetch nameResources/schemata.json: ${response.status}`);
			}

			let schemata;
			try {
				schemata = await response.json();
			} catch (error) {
				console.error("Unable to parse schemata.json:", error);
				schemata = [];
			}

			BINData.setSchemata(Array.isArray(schemata) ? schemata : []);
			BINData.increaseBackgroundState();
		} catch (error) {
			console.error("Failed to load schemata.json:", error);
		}
	};

	const loadResources = async () => {
		await Promise.all([
			loadSpecialCharsAndOptions(),
			loadDisplayOptions(),
			loadJournalAbbreviations(),
			loadUrlSpecificAdjusters(),
			loadPublisherInfo(),
			loadSchemata(),
		]);
	};

	loadResources().catch(console.error);
}());
