# Scout

Dossier de scouting League of Legends : on rentre les 5 joueurs d'une équipe
(un par rôle), le programme lit leurs ranked via l'API Riot et sort un rapport
complet, consultable dans le navigateur et imprimable en PDF.

## Lancer

```bash
pip install -r requirements.txt
python app.py
```

Ça ouvre http://127.0.0.1:5057. Rentre les Riot ID (`Pseudo#TAG`), le nom de
l'équipe, puis « Lancer l'analyse ».

## La clé API

La clé Riot se met dans `key.txt` à la racine (ou dans la variable
d'environnement `RIOT_API_KEY`). `key.txt` est dans le `.gitignore`, comme le
cache et les rapports générés : rien de tout ça ne part sur GitHub.

Une clé de développement expire toutes les 24 h et est limitée à 100 requêtes
par 2 minutes. Le programme lit les limites renvoyées par Riot et s'y adapte
tout seul, donc une clé de production marche sans rien changer — juste plus vite.

Ordre de grandeur avec une clé de dev : une game = 2 requêtes (match +
timeline). 5 joueurs × 100 games ≈ 15-20 min la première fois. Les games sont
gardées en cache (`cache/`, compressé) pour toujours : relancer, ou scouter une
équipe qui a joué contre celle-ci, est quasi instantané.

## Ce que contient le rapport

**Vue d'ensemble** : rang, games, WR, KDA, GD@15, morts < 14 min, champions
principaux, bans conseillés pour l'équipe, signaux clés par joueur. Les smurfs
probables (score ≥ 80) apparaissent sous leur joueur.

**Par joueur**
- Rangs (SoloQ, Flex, Ranked 5 stack…), sorts d'invocateur.
- Signaux : tableau des indicateurs qui ressortent (indicateur · valeur ·
  contexte) ; bordure verte = point fort, rouge = faiblesse, grise = info.
- Bilan, early à 15 min, style de jeu, durée et côté bleu/rouge.
- Détail de l'early à 10 et 15 min : écarts d'or/CS/XP, morts en 1v1, morts sur
  gank, first blood donné, WR en avance / en retard, timing niveau 6, premier retour.
- Champions : G, WR, games sur 30 j, KDA, CS/min, dégâts/min, KP, GD/CSD@15,
  rune et premier item les plus fréquents, date.
- Contre quel vis-à-vis, contre quelle classe de champion.
- Cartes kills/assists/morts avant 14 min, heatmaps, temps par zone ; pathing
  jungle, roams du mid, déplacements du support.
- Objectifs (participation drakes, grubs, héraut, nashor), gestion de partie
  (avances perdues, remontées, FF), maîtrises et picks cachés (grosse maîtrise,
  0 ranked sur la période).

**Smurf probable (score ≥ 80)** : analysé exactement comme un titulaire, page
juste après son joueur, avec le pool combiné main + smurf. Ses champions
comptent dans les bans conseillés.

**Smurfs ajoutés à la main** : si tu connais un compte secondaire que la
détection n'a pas trouvé, clique sur **Ajouter des smurfs** dans le rapport,
entre un ou plusieurs Pseudo#TAG par joueur (+ / × pour ajouter ou retirer une
ligne) puis **Relancer l'analyse avec ces smurfs**. Ils sont traités comme un
smurf à 80+ (page, pool combiné, bans) et marqués « ajouté manuellement » au
lieu d'un score. Ils sont gardés dans le rapport : un rafraîchissement les
reprend, et rouvrir le bouton permet de les modifier. Un Riot ID inconnu est
signalé tout de suite, avant de relancer.

**Botlane**, **Premades**, **Compos en équipe**, **Détection de smurfs** (tableau
des candidats avec chaque critère).

Compos en équipe : en plus des ranked, on prend les normales (draft, blind,
quickplay), la Clash et les customs (scrims) sur la Faille, dès que 3 joueurs
de la liste ou plus sont dans la même équipe. Ces games ne servent qu'à cette
page (pas aux stats par joueur) et ne coûtent que les games à 3+ joueurs.

## Rafraîchir un rapport

- **Rafraîchir** : relance l'analyse avec les mêmes joueurs et réglages. Les
  games déjà téléchargées viennent du cache, c'est rapide.
- **Rafraîchissement complet** : retélécharge toutes les games (cache ignoré)
  et reconstruit le rapport avec la version actuelle de l'analyse. Plus long
  (jusqu'à ~20 min avec une clé dev).

Changement de clé API : Riot chiffre les PUUID différemment selon l'app de la
clé. Une game lue pour un joueur doit contenir son PUUID ; sinon elle vient
d'une autre clé et est retéléchargée automatiquement (le rapport indique
combien).

## Face à face

Menu « Face à face » : choisir deux rapports existants (par exemple ta propre
équipe et l'adversaire). Comparaison :
- rôle par rôle sur ~20 indicateurs, le meilleur des deux en gras ;
- matchups de lane : résultats de chaque joueur contre les champions que son
  vis-à-vis joue le plus, et contre sa classe principale ;
- bans conseillés dans les deux sens ;
- stats en stack (WR, objectifs pris en premier, profil de dégâts) ;
- les games où les deux équipes se sont déjà croisées, avec le score.

## Draft

Menu « Draft » (ou bouton « Draft contre eux » dans un rapport) : choisir
l'équipe adverse. Le simulateur joue une **draft de tournoi complète** des deux
côtés, chaque équipe cherchant la meilleure draft pour elle, dans l'ordre :

| Phase   | Ordre |
|---------|-------|
| Bans 1  | B1 R1 B2 R2 B3 R3 |
| Picks 1 | B1 · R1 R2 · B2 B3 · R3 |
| Bans 2  | R4 B4 R5 B5 |
| Picks 2 | R4 · B4 B5 · R5 |

**Le win rate** additionne (en log-odds) :
- **Matchups de lane** : WR u.gg de chaque champion contre son vis-à-vis,
  ramené vers ce que prédisent les WR des deux champions quand il y a peu de games.
- **Synergies** : les duos u.gg (top–jungle, mid–jungle, jungle–support,
  ADC–support), comparés à ce que les deux champions font chacun de leur côté.
- **Contres hors lane et autres duos** : chaque champion contre les quatre
  adversaires qui ne sont pas face à lui, et les duos que u.gg ne donne pas.
  Appris sur 2,2 millions de games ranked publiques (`scoutlib/ratings.json`).
  C'est là que se voient « peel bat engage », « poke bat peel », « engage bat poke ».
- **Niveau des joueurs** : maîtrise et games du joueur sur le champion (main +
  smurfs), sur une courbe mesurée sur les mêmes games : une première game coûte
  ~7,5 points par rapport à un champion à 50–100k, un main (600k+) en gagne ~2,7.
  Sans rapport, une équipe vaut une équipe moyenne.

**Selon la durée** : certains champions gagnent plus les games courtes, d'autres
les longues. Ça ne change pas le win rate de la draft mais dit *quand* elle gagne :
la page trace notre win rate de 18 à 42 min. En équipe (games pro), l'effet va
dans le même sens mais est environ deux fois plus faible.

**Le plan de jeu** oriente nos picks : un rythme (early, régulier, late) et/ou un
style (engage, peel, poke). Il ne change pas le calcul du win rate ; la page dit
combien de points il coûte par rapport à la meilleure draft libre. Les styles sont
notés sur 5 dans `scoutlib/styles.json` (modifiable à la main ou dans la page) :
des notes au jugé, ajustées de 1 point au plus d'après les résultats réels.

**Le choix** tient aussi compte de préférences qui ne changent pas le win rate
affiché : les joueurs prennent surtout ce qu'ils jouent vraiment (désactivable)
et on évite une équipe presque toute AD ou toute AP (`scoutlib/profiles.json`,
mesuré sur les games du cache).

Comment il drafte : à chaque étape il prend les 8 meilleures options et joue 12
suites possibles de la draft pour chacune, avec des goûts un peu différents ; le
win rate d'une option est leur moyenne. Les options trop proches pour être
départagées sont marquées « équivalente ». Un pick dont l'adversaire n'a pas
encore pris le rôle est jugé contre les réponses qui lui restent ; un matchup
avec peu de games est compté comme un peu pire qu'il n'en a l'air.

La draft est une ligne : chaque étape décide avec ce qui a déjà été joué, et
rien d'autre. Entrer un champion (« ils ont pris ça », ou « moi je prendrais ça
ici ») remplace seulement son étape : ce qui vient avant ne bouge jamais, ce qui
vient après s'adapte. Si le passé rend la saisie impossible (champion déjà banni
ou pris), l'étape est marquée « ! » et le panneau dit pourquoi.

Pendant une draft :
- taper le début du nom puis **Entrée**, ou cliquer dans la grille ou sur une
  option : l'étape est jouée et on passe à la suivante. **Ctrl+Z** annule ;
- trait plein = joué, pointillé = prévu par le simulateur. À leurs étapes, la
  colonne « Probable » dit ce qu'ils risquent de prendre ;
- le rôle est deviné (rôle habituel du champion). Pour un flex mal placé :
  changer le rôle dans le panneau, ou « Échanger leurs rôles » quand il le propose ;
- le win rate du haut est la moyenne des suites possibles ; le tableau en montre
  une seule. 2 ou 3 points d'écart, c'est presque égal.

**Fearless / bans en plus** (dans « Réglages et fearless ») : des champions que
personne ne peut prendre, en plus des 10 bans. « + les 10 picks de cette draft »
prépare la game suivante d'une série. Réglages et draft sont gardés dans le
navigateur, par rapport.

Données : fichiers publics de u.gg (`matchups` et `champion_duos`, ranked solo,
monde, deux derniers patchs fusionnés), lus pour tous les champions une fois
par patch (~1 min la première fois), puis une table par elo dans
`cache/ugg/matrix`. Aucune requête à l'API Riot. Si quelques fichiers manquent,
la table sert quand même et la page le dit ; si u.gg ne répond pas, la page
affiche l'erreur et un bouton « Réessayer ».

Vérifier et régler :
- `node --test tests/draft.test.js` et `python -m unittest discover tests` ;
- `node tools/backtest.js` : compare le score aux vraies games du cache
  (`--queue 0,700` pour les customs et la Clash seulement) ;
- `python tools/profiles.py` : refait `scoutlib/profiles.json` ;
- `python tools/ratings.py` : réapprend les contres, les duos et l'early / late, et
  les vérifie sur des games plus récentes que celles apprises (`--styles` ajuste
  aussi les styles). Demande `numpy`, `scipy`, `pyarrow` et ~250 Mo de games la
  première fois. Source : [DSCI6523_LeagueofLegends](https://huggingface.co/datasets/rubiogarciaf/DSCI6523_LeagueofLegends),
  mai–juillet 2026 (patchs 16.9 à 16.14), licence **usage éducatif uniquement**.

## Détection de smurfs

Quand quelqu'un a un deuxième compte, ses potes jouent aussi avec. Pour chaque
joueur P :

1. On prend ses partenaires : les autres joueurs de la liste + les comptes
   avec qui il a joué au moins 3 games, **toutes files confondues** (ARAM,
   normales, ranked : ces games servent aussi pour les horaires).
2. On lit les games de ces partenaires **sans** P, et on note avec qui ils
   jouent.
3. Un compte qui revient souvent avec eux, qui n'a jamais été dans une game de
   P (ni avec, ni contre) et qui n'a jamais joué pendant une game de P est un
   candidat.
4. Indice principal : les **enchaînements**. La game de P finit à 20:10 et
   celle du candidat commence à 20:20 (ou l'inverse) : c'est ce que fait
   quelqu'un qui change de compte. Plusieurs enchaînements sans aucun
   chevauchement = très probablement la même personne. Poids selon l'écart :
   ≤ 15 min compte plein, ≤ 30 min 0,6, ≤ 60 min 0,3 (un enchaînement lâche
   seul pèse peu, mais s'il revient souvent il compte).
5. Le reste du score : games et partenaires en commun, mêmes horaires, games
   les jours où P ne joue pas, niveau du compte. Même rôle et mêmes champions
   ne font qu'**ajouter** des points : un smurf sert souvent à entraîner
   d'autres champions en secret, ne pas les jouer n'est donc pas un contre-indice.
   Sans aucun enchaînement, un compte plafonne vers 70 et n'atteint pas le seuil
   d'analyse complète (80).
6. Les meilleurs candidats sont vérifiés : on récupère leur liste de games, on
   estime l'heure de chacune à partir de son identifiant (les IDs de match
   augmentent avec le temps), et on télécharge celles qui tombent près d'une
   game de P : pour écarter un chevauchement et trouver d'autres enchaînements.

Trois niveaux de recherche (rapide / normale / poussée) selon le temps qu'on
veut y mettre. Un score élevé reste un indice, pas une preuve.

## Organisation du code

```
app.py              serveur Flask local + API JSON
scoutlib/riot.py    client Riot : limites lues dans les en-têtes, cache gzip
scoutlib/static.py  Data Dragon en français (champions, items, runes, sorts)
scoutlib/geo.py     zones de la carte (lanes, rivières, jungles alliée/ennemie)
scoutlib/extract.py une game -> stats d'un joueur (match + timeline)
scoutlib/player.py  agrégats par joueur
scoutlib/team.py    botlane, premades, games en stack
scoutlib/smurf.py   comptes secondaires
scoutlib/counters.py matchups et duos u.gg pour la draft
scoutlib/styles.json style de compo de chaque champion (engage/peel/poke)
scoutlib/insights.py signaux (indicateurs qui ressortent)
scoutlib/report.py  orchestration, sauvegarde du rapport
web/                interface (HTML/CSS/JS sans build)
web/draft.js        simulateur de draft (sans DOM, tourne dans draftworker.js)
```
