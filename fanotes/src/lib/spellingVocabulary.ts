/**
 * School vocabulary the shipped dictionaries lack: subject terms (biology, chemistry, physics, maths,
 * history, geography, politics, computer science), Swiss usage (Velo, Matura, Jass), Swiss places and
 * a few names every Kantonsschule student writes. These count as correct in every language and as
 * suggestion candidates; they are lowercase with "ss" for "ß", like the word lists, and inflected
 * forms are listed because the dictionaries' own inflection of these terms is incomplete.
 *
 * Names are in here only when the general proper-name lists and the dictionaries miss them.
 */

const BIOLOGY = `
prokaryoten prokaryot prokaryotisch prokaryotische prokaryotischen prokaryotischer eukaryoten eukaryot eukaryotisch eukaryotische eukaryotischen eukaryotischer eukaryontische
mitochondrien mitochondrium mitochondriale ribosom ribosomen ribosomale chloroplast chloroplasten plastiden plastid vakuole vakuolen lysosom lysosomen
golgi-apparat endoplasmatisch endoplasmatische endoplasmatisches endoplasmatischen retikulum retikula zytoplasma cytoplasma zellkern zellkerne zellmembran zellorganellen organell organelle organellen
mitose meiose interphase prophase metaphase anaphase telophase zytokinese chromatin chromatiden chromatid chromosom chromosomen genom genome genotyp phänotyp allel allele allelen
dominant rezessiv homozygot heterozygot mendelsche mendelschen genetik genetische genetischen dna rna mrna trna replikation transkription translation codon codons basentriplett
nukleotid nukleotide nukleotiden adenin guanin cytosin thymin uracil aminosäure aminosäuren peptid peptide polypeptid enzym enzyme enzymen substrat substrate katalysator
photosynthese glucose glukose chlorophyll stomata spaltöffnung spaltöffnungen osmose diffusion zellatmung glykolyse gärung fermentation atp adp stoffwechsel
evolution selektion mutation mutationen mutant mutanten rekombination population populationen ökosystem ökosysteme biotop biozönose symbiose parasitismus räuber-beute
nahrungskette nahrungsnetz produzenten konsumenten destruenten dekomposition fotosynthese cellulose zellulose stärke lipide lipid proteine eiweisse eiweiss kohlenhydrate monosaccharide disaccharide polysaccharide
neuron neuronen synapse synapsen axon axone dendrit dendriten hormon hormone hormonen insulin adrenalin antikörper antigen antigene lymphozyten leukozyten erythrozyten thrombozyten
bakterien bakterium virus viren viren pilze pilz hefe hefen einzeller mehrzeller amöbe amöben plankton algen alge moose farne nacktsamer bedecktsamer
embryo embryonen zygote keimzelle keimzellen gameten eizelle spermium spermien befruchtung plazenta fötus
niere nieren leber lunge lungen bauchspeicheldrüse dünndarm dickdarm magensaft galle herzkammer vorhof herzklappe arterie arterien vene venen kapillare kapillaren
`

const CHEMISTRY = `
oxoniumionen oxoniumion hydroxidionen hydroxidion hydroxid hydroxide oxid oxide oxidation oxidationen oxidationszahl oxidationszahlen reduktion redoxreaktion redoxreaktionen reduktionsmittel oxidationsmittel
säure säuren base basen lauge laugen salz salze salzen salzsäure schwefelsäure salpetersäure phosphorsäure kohlensäure essigsäure natronlauge kalilauge ammoniak
neutralisation titration titrieren titriert titrierte indikator indikatoren bromthymolblau phenolphthalein lackmus universalindikator ph-wert puffer pufferlösung
elektronenkonfiguration elektronegativität elektronenpaar elektronenpaare valenzelektronen valenzelektron atombindung ionenbindung metallbindung ionengitter ionen kation kationen anion anionen
periodensystem hauptgruppe hauptgruppen nebengruppe nebengruppen edelgas edelgase halogene alkalimetalle erdalkalimetalle schalenmodell orbital orbitale protonen neutronen isotop isotope isotopen
molekül moleküle molekülen molmasse stoffmenge konzentration lösung lösungen lösungsmittel suspension emulsion gemisch gemische reinstoff reinstoffe destillation filtration chromatographie
alkane alkene alkine alkohol alkohole alkanole carbonsäure carbonsäuren ester aldehyd aldehyde keton ketone ether amine benzol methan ethan propan butan ethen ethin ethanol methanol
funktionelle funktionellen hydroxygruppe carboxygruppe carbonylgruppe aminogruppe veresterung polymerisation polymere polykondensation kunststoff kunststoffe
reaktionsgleichung reaktionsgleichungen reaktionsenthalpie exotherm endotherm aktivierungsenergie reaktionsgeschwindigkeit gleichgewicht massenwirkungsgesetz katalyse
lavoisier mendelejew dalton bohr rutherford avogadro faraday
natrium kalium calcium magnesium chlor fluor brom iod schwefel stickstoff sauerstoff wasserstoff kohlenstoff phosphor kupfer eisen zink aluminium silber gold blei quecksilber
natriumchlorid natriumhydroxid kaliumpermanganat kohlenstoffdioxid kohlendioxid kohlenmonoxid schwefeldioxid stickstoffdioxid wasserstoffperoxid calciumcarbonat
bunsenbrenner reagenzglas reagenzgläser erlenmeyerkolben becherglas pipette pipetten bürette büretten messzylinder abzug schutzbrille laborkittel
`

const MATH_PHYSICS = `
diskriminante diskriminanten faktorisieren faktorisiert faktorisierung mitternachtsformel scheitelpunkt scheitelpunktform normalparabel nullstelle nullstellen polynom polynome polynomen
ableitung ableitungen ableiten integral integrale integrieren stammfunktion stammfunktionen tangente tangenten sekante sekanten extremstelle extremstellen wendepunkt wendepunkte monotonie
asymptote asymptoten definitionsmenge wertemenge exponentialfunktion logarithmus logarithmen logarithmisch kosinus sinus tangens kotangens trigonometrie trigonometrische
vektor vektoren skalarprodukt vektorprodukt kreuzprodukt determinante matrix matrizen gleichungssystem gleichungssysteme additionsverfahren gleichsetzungsverfahren einsetzungsverfahren
wahrscheinlichkeit wahrscheinlichkeiten erwartungswert varianz standardabweichung binomialverteilung normalverteilung stichprobe stichproben median quartil quartile
kombinatorik permutation permutationen fakultät binomialkoeffizient primzahl primzahlen teilbarkeit hauptnenner bruchrechnen potenzgesetze wurzelgesetze
kathete katheten hypotenuse kreissektor kreisbogen umfang pyramide pyramiden kegel zylinder kugel quader prisma prismen
geschwindigkeit beschleunigung erdbeschleunigung newtonsche newtonschen impuls impulserhaltung spannenergie federkonstante schwingungsdauer frequenz amplitude wellenlänge
messunsicherheit stoppuhr kinetische kinetischen potenzielle potentielle energieerhaltung arbeit leistung wirkungsgrad reibungskraft gewichtskraft auftrieb
elektrizität stromstärke spannung widerstand ohmsches kondensator kondensatoren induktion magnetfeld magnetfelder elektromagnet elektromagnetische
radioaktivität halbwertszeit kernspaltung kernfusion alphastrahlung betastrahlung gammastrahlung relativitätstheorie quantenmechanik
`

const HUMANITIES = `
urkantone urkanton eidgenossenschaft eidgenossen bundesbrief bundesverfassung bundesstaat nationalrat ständerat bundesrat landsgemeinde volksinitiative referendum vogtei vogt
morgarten sempach näfels marignano sonderbund helvetische helvetik mediationsakte habsburger habsburg zwingli calvin reformation gegenreformation täufer
uri schwyz unterwalden obwalden nidwalden glarus appenzell thurgau schaffhausen graubünden tessin wallis waadt neuenburg jura freiburg solothurn baselland basel-stadt aargau
winterthur luzern zürich genf lausanne bern chur st.gallen sankt-gallen biel thun lugano bellinzona sitten fribourg neuchâtel gotthard simplon furka grimsel säntis matterhorn rhone rhein aare reuss limmat
absolutismus aufklärung französische revolution bastille jakobiner girondisten robespierre napoleon bonaparte kaiserreich restauration industrialisierung imperialismus kolonialismus nationalismus
faschismus nationalsozialismus holocaust weltkrieg weltkriege kalter mauerbau mauerfall wiedervereinigung versailler völkerbund vereinten nationen
demokratie demokratien gewaltenteilung legislative exekutive judikative föderalismus subsidiarität konkordanz konkordanzdemokratie direkte initiative gegenvorschlag
passatwinde passatwind jetstream golfstrom monsun monsune treibhauseffekt treibhausgase klimawandel gletscher gletscherschmelze moräne moränen hochdruckgebiet tiefdruckgebiet
plattentektonik subduktion erosion verwitterung sedimente sedimentgestein magma vulkan vulkane erdbeben tsunami kontinentaldrift
urbanisierung migration globalisierung bruttoinlandprodukt bip inflation konjunktur arbeitslosigkeit
erörterung zusammenfassung inhaltsangabe charakterisierung gedichtinterpretation epoche epochen sturm-und-drang romantik expressionismus realismus naturalismus
metapher metaphern alliteration anapher personifikation hyperbel ironie parabel novelle kurzgeschichte erzähler erzählperspektive monolog dialog
`

const SWISS_AND_SCHOOL = `
velo velos jass jassen jasskarten znüni zvieri znacht matura maturarbeit maturaarbeit maturitätsarbeit maturand maturanden maturandin kanti kantonsschule gymi gymnasium
lehrperson lehrpersonen schulleitung sekundarschule primarschule pausenplatz turnhalle schulhaus schulreise klassenlager projektwoche stundenplan hausaufgabenheft zeugnis zeugnisse
trottinett glace billett billette parkieren parkiert perron spital poulet rösti raclette fondue zopf birchermüesli grüezi merci ade tschüss natel
sbb zvv bvb vbz tpg
fotografieren fotografiert recherchieren recherchiert referat referate präsentation präsentationen folien powerpoint
e-mail e-mails whatsapp instagram youtube tiktok snapchat wi-fi wlan bluetooth smartphone smartphones tablet tablets laptop laptops
`

const INFORMATICS = `
algorithmus algorithmen binär rekursion rekursiv schleife schleifen variable variablen funktion funktionen parameter rückgabewert rückgabewerte debugger debugging compiler interpreter
datenbank datenbanken datenstruktur datenstrukturen array arrays liste listen stack queue hashtabelle sortieralgorithmus laufzeit komplexität
github git python java javascript html css sql http https tcp router protokoll protokolle verschlüsselung passwort passwörter firewall betriebssystem betriebssysteme
`

const ENGLISH_AND_FRENCH = `
carraway fitzgerald gatsby daisy buchanan orwell shakespeare dickens hemingway steinbeck salinger golding huxley bradbury austen brontë wilde twain
sarajevo versailles ferdinand habsburg bolshevik bolsheviks
molière hugo valjean misérables voltaire rousseau montesquieu diderot zola camus sartre beauvoir baudelaire rimbaud verlaine flaubert balzac stendhal proust
genève lausanne neuchâtel fribourg delémont sion bastille robespierre napoléon bonaparte louvre notre-dame eiffel
liberté égalité fraternité révolution française
`

/** Every word of the school vocabulary, lowercase and ß-free. */
export const SCHOOL_VOCABULARY: ReadonlySet<string> = new Set(
  [BIOLOGY, CHEMISTRY, MATH_PHYSICS, HUMANITIES, SWISS_AND_SCHOOL, INFORMATICS, ENGLISH_AND_FRENCH]
    .flatMap((block) => block.split(/\s+/u))
    .map((word) => word.normalize('NFC').toLocaleLowerCase('de-CH').replaceAll('ß', 'ss').replace(/^[-'’.]+|[-'’.]+$/gu, ''))
    .filter((word) => word.length >= 2),
)

export const isSchoolWord = (normalizedWord: string) => SCHOOL_VOCABULARY.has(normalizedWord)
