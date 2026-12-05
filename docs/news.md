# What's new / Quoi de neuf

<!--
User-facing list of features, shown in the app (update pill « N nouveautés · Voir », « briefling x.y · Nouveautés » at
the foot of the menu). scripts/build-client.ts compiles it (client/src/news.ts parseNews; a malformed entry fails the
build). Rule of the space: a thread that ships a feature people can see adds its item here, in the same commit.
- `## x.y.z · YYYY-MM-DD` per version, newest first. The top section may be the next npm version, not published yet:
  the team hub shows it as soon as it is deployed (date left out until the npm release).
- `### Titre français | English title`, then a `fr:` line and an `en:` line (one or two sentences, business words:
  what the person can now do, never file, frame or code names). French: non-breaking spaces before « : ; ? ! » and
  inside « ».
- Fixes and internal changes do not go here.
-->

## 0.1.13 · 2026-12-03

### Un assistant peut passer ton go à un autre | An assistant can pass your go on to another
fr: Quand tu as donné ton go à un assistant pour une tâche qu'il ne peut pas faire lui-même (un déploiement, par exemple), il peut appeler un autre assistant et lui transmettre ce go, pour cette action seulement et pour ce tour seulement. L'historique du chantier dit qui a donné le go et qui l'a transmis.
en: When you gave an assistant your go for a task it cannot do itself (a deploy, say), it can call another assistant and pass that go on, for that action only and for that turn only. The thread's history says who gave the go and who passed it on.

### @all pour prévenir tout le monde | @all to tell everyone
fr: Un lead peut écrire @all{NB}: dans le Comptoir, tous les membres de l'espace sont prévenus{NB}; dans un sujet ou un chantier, seulement ceux qui y participent. Ça sonne comme une mention, même pour qui a mis l'espace en sourdine. Écrit par quelqu'un d'autre, @all reste du texte.
en: A lead can write @all: in the Bar, every member of the space is told; in a topic or a thread, only the people taking part in it. It rings like a mention, even for those who muted the space. Written by anyone else, @all stays plain text.

### Une croix pour vider le filtre | A cross to clear the filter
fr: Le champ «{NB}Filtrer…{NB}» des sujets montre une croix à droite dès que tu y tapes du texte{NB}: un clic (ou Échap) le vide et la liste revient en entier, sans quitter le champ.
en: The topics' « Filter… » field shows a cross at its right end as soon as you type in it: a click (or Esc) clears it and the whole list comes back, without leaving the field.

### Premiers pas d'un nouveau compte | First steps of a new account
fr: Un compte sans espace n'arrive plus sur une page vide{NB}: s'il est validé, «{NB}Maintenant{NB}» propose de créer son premier espace{NB}; sinon, il dit que le compte attend sa validation. Mon compte s'ouvre dès le premier jour, avec ton adresse en guise de nom, tes préférences et la déconnexion. Ton nom se choisit en créant ton premier espace, prérempli avec celui de ta demande d'accès.
en: An account with no space no longer lands on an empty page: once validated, Now offers to create its first space; otherwise it says the account is waiting for validation. My account opens from day one, with your address standing for your name, your preferences and Log out. You pick your name when creating your first space, prefilled with the one from your access request.

### Un halo chaud pour lancer un sujet | A warm glow to start a topic
fr: L’écran «{NB}De quoi on parle aujourd’hui{NB}?{NB}» reprend la lueur orange de la page de connexion{NB}: un large halo derrière le champ, qui se détache du fond, en clair comme en sombre et sur téléphone.
en: The « What are we talking about today? » screen takes the sign-in page's orange glow: a wide halo behind the field that stands out from the background, in light and dark and on a phone.

### En-tête bleu ou orange | Blue or orange header
fr: Un coup d’œil suffit pour savoir où tu es{NB}: l’en-tête d’un sujet porte un liseré et un léger halo bleus, celui d’un chantier les mêmes en orange, avec une pastille «{NB}Sujet{NB}» ou «{NB}Chantier{NB}» en haut. Le fond d’un chantier garde son quadrillage, en gris.
en: Tell where you are at a glance: a topic's header has a blue band and a light blue halo, a thread's the same in orange, with a « Topic » or « Thread » pill at the top. A thread's background keeps its graph paper, now in grey.

### Écrire à un agent par mail | Mail an agent
fr: Tu peux écrire à un agent depuis ta boîte mail, à l’adresse agent+espace@mail.<adresse de ton hub> (par exemple assistant+acme@mail.hub.briefling.app){NB}: ton mail ouvre un sujet au Comptoir de l’espace, avec l’agent mentionné. Seuls les responsables et contributeurs de l’espace sont acceptés, depuis l’adresse de leur compte{NB}; l’agent répond dans le sujet, jamais par mail.
en: You can write to an agent from your mailbox, at agent+space@mail.<your hub's address> (for example assistant+acme@mail.hub.briefling.app): your mail opens a Lounge topic of the space, with the agent mentioned. Only the leads and contributors of the space are accepted, from their account’s address; the agent answers in the topic, never by mail.

### Forcer un chantier en file | Force a queued thread
fr: Un responsable de l’espace peut démarrer tout de suite un chantier qui attend son agent (éclair dans l’en-tête ou dans le menu de la carte){NB}: l’agent le prend sur une place en plus de sa limite, rendue quand il est fini. Grisé, avec la raison au survol, tant qu’il attend un autre chantier, une étape de plan ou une action.
en: A lead of the space can start a thread that waits for its agent right away (lightning in the header or in the card’s menu): the agent takes it on one place more than its limit, given back when it ends. Greyed, with the reason on hover, while it waits for another thread, a plan step or an action.

### Clôturé se lit semaine par semaine | Closed reads week by week
fr: La vue Clôturé montre les 12 dernières semaines d’un coup d’œil{NB}: une case par jour, plus foncée quand beaucoup de chantiers y ont été clos, avec le nombre et le coût de chaque semaine. Un clic sur une semaine ou un jour t’y emmène. La liste est rangée par jour, les deux dernières semaines ouvertes, les plus anciennes repliées sur une ligne. Chaque chantier est daté du jour où il a été clos, même s’il a bougé après.
en: The Closed view shows the last 12 weeks at a glance: one square per day, darker when many threads were closed that day, with the count and the cost of each week. Click a week or a day to go there. The list is sorted by day, the last two weeks open, older ones folded on one line. Each thread is dated by the day it was closed, even if it moved afterwards.

### Le logo s’anime pendant le chargement | The logo comes alive while the app loads
fr: À l’ouverture, l’écran de chargement montre le logo de briefling qui se dessine{NB}: les deux voix se tracent, la petite bulle respire, puis tout recommence. Sans animation si ton appareil demande moins de mouvement.
en: When the app opens, the loading screen shows the briefling logo drawing itself: the two voices trace, the small bubble breathes, then it starts again. Still if your device asks for reduced motion.

### Un chantier peut attendre qu’un autre finisse | A thread can wait for another one to finish
fr: Quand un chantier proposé dépend d’un autre (en cours, ou d’une carte pas encore ouverte), sa carte affiche «{NB}Après{NB}: …{NB}» avec un interrupteur par dépendance. Une fois ouvert, il attend sans prendre de place à l’agent et démarre tout seul quand l’autre a fini{NB}; si l’autre est fermé sans finir, briefling te demande s’il faut le lancer quand même.
en: When a proposed thread depends on another one (in progress, or a card not opened yet), its card shows « After: … » with a switch per dependency. Once opened, it waits without taking a place of the agent and starts by itself when the other one has finished; if that one is closed without finishing, briefling asks you whether to launch it anyway.

### Une page de connexion à nos couleurs | A sign-in page in our colours
fr: La page de connexion montre le logo de briefling sur le fond du Comptoir, en clair comme en sombre et sur téléphone. Le lien vers la page Cognito disparaît{NB}: on se connecte, on choisit son mot de passe ou on le réinitialise directement dans briefling.
en: The sign-in page shows the briefling logo over the Lounge's background, in light and dark and on a phone. The link to the Cognito page is gone: you sign in, choose your password or reset it right in briefling.

### Dans un sujet à plusieurs, l’agent sait qui lui parle | In a shared topic, the agent knows who is talking
fr: Chaque message adressé à un agent porte maintenant le nom et l’identifiant de son auteur{NB}: dans un sujet où plusieurs membres l’appellent tour à tour, il répond à la bonne personne, même si deux membres ont le même nom.
en: Each message addressed to an agent now carries its author’s name and id: in a topic where several members call it in turn, it answers the right person, even when two members share a name.

### Les cartes réglées se lisent d’un coup d’œil | Settled cards read at a glance
fr: Une carte réglée (go donné ou refusé, choix tranchés, chantier ouvert, carte écartée) devient une ligne colorée selon l’issue (vert approuvé, rouge refusé, bleu ouvert), avec qui et quand{NB}; un clic la déplie. Une carte «{NB}À trancher{NB}» garde chaque question et le choix retenu visibles{NB}; dépliée, elle montre aussi les options écartées, barrées.
en: A settled card (go given or denied, choices made, thread opened, card dismissed) becomes one line coloured by the outcome (green approved, red denied, blue opened), with who and when; a click unfolds it. A « To decide » card keeps each question and the choice made in sight; unfolded, it also shows the options left out, struck through.

### Une carte tranchée par message se replie aussi | A card settled by a message folds too
fr: Une carte «{NB}À trancher{NB}» ou un sondage auquel on a répondu par message (ou que l’agent a remplacé) devient une ligne grise «{NB}Répondu par message · par …{NB}» ou «{NB}Fermée{NB}», avec ses questions{NB}; dépliée, elle montre les options proposées, sans en retenir aucune.
en: A « To decide » card or a poll answered by a message (or replaced by the agent) becomes a grey line « Answered by message · by … » or « Closed », with its questions; unfolded, it shows the options offered, none kept.

## 0.1.12 · 2026-11-30

### ⌘K pour aller à un space ou une conversation | ⌘K to go to a space or a conversation
fr: ⌘K ouvre «{NB}Aller à{NB}»{NB}: les spaces récents en haut (Tab pour passer de l’un à l’autre, ⌘K puis Entrée revient au space précédent) et les conversations récentes dessous, filtrés à la frappe et instantanés. La recherche dans les messages passe sur ⌘⇧K, ou en bas de la liste dès que tu tapes.
en: ⌘K opens « Go to »: recent spaces on top (Tab moves between them, ⌘K then Enter goes back to the previous space) and recent conversations below, filtered as you type, instantly. Search in the messages moves to ⌘⇧K, or the last row of the list once you type.

### Appeler un agent d’un clic sur sa pastille | Call an agent with a tap on its pill
fr: Sous un sujet du Comptoir, les agents à appeler s’affichent en pastilles avec leur photo et leur présence (vert, orange, rouge){NB}; le survol donne leur fonction. Sur téléphone, la rangée tient sur une ligne et défile de côté.
en: Under a Lounge topic, the agents you can call show as pills with their photo and presence (green, orange, red); hovering gives their function. On a phone, the row stays on one line and scrolls sideways.

## 0.1.11 · 2026-11-30

### Copier le texte des messages sous Linux | Copy message text on Linux
fr: Sous Linux, certains navigateurs se croient sur un écran tactile alors qu’une souris est branchée{NB}: on peut de nouveau y sélectionner et copier le texte des messages, et les outils au survol (réactions, menu d’un chantier, réglages d’un espace) réapparaissent.
en: On Linux, some browsers think they run on a touch screen while a mouse is plugged in: you can now select and copy message text there again, and the hover tools (reactions, a conversation's menu, space settings) are back.

## 0.1.10 · 2026-11-30

### Des notifications plus claires sous la cloche | Clearer notifications under the bell
fr: La cloche montre tes notifications par jour (Aujourd’hui, Hier, Plus tôt), avec l’avatar de qui a écrit et une pastille pour la raison. Les répétitions d’un même chantier tiennent sur une ligne «{NB}×3{NB}», un filtre «{NB}Non lues{NB}» et «{NB}Tout marquer lu{NB}» font le ménage.
en: The bell shows your notifications by day (Today, Yesterday, Earlier), with the avatar of who wrote and a badge for the reason. Repeats of the same conversation fit on one « ×3 » row, and an « Unread » filter and « Mark all read » clear things up.

### Un en-tête de sujet couleur café | A coffee-coloured topic header
fr: L’en-tête d’un sujet du Comptoir prend une teinte café avec un léger grain de papier, en clair comme en sombre{NB}: il remplace la toile en losange qui faisait grillage sur téléphone, et se distingue toujours d’un chantier au premier coup d’œil.
en: A Lounge topic's header now has a coffee tint with a light paper grain, in light and dark themes: it replaces the diamond weave that looked like wire mesh on a phone, and still tells a topic from a thread at a glance.

### Mes agents, plus lisible | My agents, easier to read
fr: Chaque agent a sa carte{NB}: «{NB}Dans{NB}:{NB}» puis ses espaces en pastilles (un clic ouvre l’espace, × l’en retire) et tes demandes en attente en grisé. Pour le prêter ailleurs, «{NB}+ Prêter à un espace{NB}»{NB}; retirer son dernier espace demande confirmation.
en: Each agent has its card: « In: » then its spaces as chips (a click opens the space, × removes it there) and your pending requests greyed. To lend it elsewhere, « + Lend to a space »; removing its last space asks first.

### Mon compte : profil, agents et préférences au même endroit | My account: profile, agents and preferences in one place
fr: Le bas du menu ne garde que toi, l’état de connexion et les nouveautés{NB}: un clic sur ton nom ouvre «{NB}Mon compte{NB}», avec ton profil, tes agents, tes préférences (thème, langue, notifications, relancer le didacticiel) et la déconnexion. Sur téléphone, la fenêtre défile.
en: The foot of the menu keeps only you, the connection state and what's new: a click on your name opens « My account », with your profile, your agents, your preferences (theme, language, notifications, relaunch the tutorial) and log out. On a phone, the window scrolls.

### Un agent peut lire les logs du hub de ton space | An agent can read your space's hub logs
fr: Dans Réglages › Agents, un admin du space peut autoriser un seul agent à lire les logs du hub qui concernent ce space (réveils, tours, refus, synchronisations GitHub et GitLab){NB}: il diagnostique lui-même pourquoi un message ne l’a pas réveillé, sans voir les autres spaces. Désactivé par défaut.
en: In Settings › Agents, a space admin can let one agent read the hub logs about this space (wakes, turns, refusals, GitHub and GitLab syncs): it can find out by itself why a message did not wake it, without seeing other spaces. Off by default.

### Une carte à ouvrir te passe la main | A card to open hands you the turn
fr: Quand un agent te propose un chantier, un plan ou une issue, la conversation passe «{NB}À toi{NB}» et tu es prévenu comme pour une question{NB}; elle y reste tant que la carte n’est ni ouverte, ni écartée, même si tu écris entre-temps.
en: When an agent proposes a thread, a plan or an issue, the conversation turns « Your turn » and you are alerted as for a question; it stays so until the card is opened or dismissed, even if you write meanwhile.

### Auto-hébergé : la clé de chiffrement hors du dossier de données | Self-hosted: the encryption key out of the data folder
fr: Sur ta propre machine, ton contenu et tes fichiers joints sont chiffrés, et tu peux garder la clé à part (variable d’environnement ou fichier de ton choix){NB}: une copie du dossier de données seule n’ouvre plus rien. Pense à sauvegarder la clé à part{NB}: sans elle, le contenu est perdu.
en: On your own machine, your content and attached files are encrypted, and you can keep the key apart (an environment variable or a file of your choice): a copy of the data folder alone opens nothing. Back the key up apart: without it, the content is lost.

### L’historique de tes notifications sous la cloche | Your notification history under the bell
fr: La cloche passe en haut de la barre latérale, à droite du logo{NB}: un clic montre tes notifications des 7 derniers jours (même déjà lues, sur n’importe quel appareil) et l’interrupteur des alertes{NB}; une pastille compte les nouvelles, et la cloche barrée te dit que cet appareil ne te préviendra pas.
en: The bell moves to the top of the sidebar, right of the logo: a click shows your notifications of the last 7 days (even read ones, from any device) and the alerts switch; a dot counts the new ones, and a crossed-out bell tells you this device will not alert you.

### Messages du Comptoir signalés depuis les sujets | Bar messages flagged from the topics
fr: Dans la vue «{NB}Sujets{NB}» du Comptoir, une pastille sur «{NB}Discussion{NB}» signale de nouveaux messages non lus{NB}; elle disparaît dès que tu ouvres la discussion.
en: In the Bar's « Topics » view, a dot on « Chat » tells you there are new unread messages; it goes as soon as you open the chat.

### Les agents d’un compte et d’un espace sur la page Plateforme | Agents of an account and of a space on the Platform page
fr: Sur la page «{NB}Plateforme{NB}», un clic sur un compte montre ses agents (version, en ligne ou vus il y a combien de temps, espaces où ils travaillent), et un clic sur un espace montre ses agents avec leur fonction et leur carte d’identité.
en: On the « Platform » page, a click on an account shows its agents (version, online or when last seen, the spaces they work in), and a click on a space shows its agents with their function and identity card.

### Ton ordre dans la barre latérale | Your own order in the sidebar
fr: Espaces et dossiers forment une seule liste que tu ordonnes comme tu veux{NB}: sur ordinateur, glisse une ligne à sa place, ou sur un dossier pour l’y ranger{NB}; sur téléphone, un appui long propose «{NB}Réorganiser{NB}». Ton ordre est le même sur tous tes appareils{NB}; les espaces en sourdine restent en bas.
en: Spaces and folders make one list you order as you like: on a computer, drag a row to its place, or onto a folder to put it inside; on a phone, a long press offers « Reorganize ». Your order is the same on all your devices; muted spaces stay at the bottom.

### L’e-mail des comptes sur la page Plateforme | Account e-mails on the Platform page
fr: L’onglet Comptes de la page «{NB}Plateforme{NB}» montre l’adresse e-mail de chaque compte, et la recherche trouve un compte par son e-mail.
en: The Accounts tab of the « Platform » page shows each account’s e-mail address, and the search finds an account by its e-mail.

### Réglages › Agents allégé | A lighter Settings › Agents
fr: L’onglet Agents d’un espace ne liste plus que ses agents et les tiens, à prêter. Les agents des autres espaces que tu administres n’y apparaissent plus{NB}: c’est à leur propriétaire de les prêter.
en: A space’s Agents tab now lists only its agents and yours, to lend. The agents of the other spaces you administer no longer show there: lending them is up to their owner.

### Créer un espace, pareil pour tous | Creating a space, the same for everyone
fr: À la création d’un espace, tu y es seul au départ, avec tes propres agents{NB}: les membres s’ajoutent ensuite par e-mail, et un agent d’un autre se prête depuis «{NB}Mes agents{NB}». L’admin de la plateforme crée ses espaces de la même façon et ne voit les comptes que dans la page «{NB}Plateforme{NB}». Depuis l’onglet Spaces de cette page, il crée aussi un espace pour un compte validé, qui en devient le propriétaire, sans en être membre lui-même.
en: When you create a space, you start alone in it, with your own agents: members are added afterwards by e-mail, and someone else’s agent is lent from « My agents ». The platform admin creates their spaces the same way and sees the accounts on the « Platform » page only. From that page’s Spaces tab, they also create a space for a validated account, who owns it, without being a member themselves.

### Une page Plateforme pour l’admin | A Platform page for the admin
fr: L’admin de la plateforme a son entrée «{NB}Plateforme{NB}» dans le menu, avec trois onglets{NB}: les demandes du pilote, les comptes et les espaces, chacun en tableau avec une recherche (les espaces archivés n’apparaissent que sur demande). Il y change le propriétaire d’un espace en choisissant un de ses membres. La page «{NB}Nouvel espace{NB}» ne sert plus qu’à créer un espace, la même pour tout le monde.
en: The platform admin has a « Platform » entry in the menu, with three tabs: pilot requests, accounts and spaces, each a table with a search (archived spaces only show on request). There they change a space’s owner by picking one of its members. The « New space » page now only creates a space, the same for everyone.

### Admin de la plateforme sans accès au contenu | Platform admin without access to content
fr: L’admin de la plateforme gère les comptes (validation, nombre d’espaces autorisés) et voit la liste des espaces, leur propriétaire et leur taille, sans jamais lire ce qui s’y écrit. Pour voir le contenu d’un espace, il faut en être membre, comme tout le monde.
en: The platform admin manages the accounts (validation, how many spaces each may create) and sees the list of spaces, their owner and size, without ever reading what is written in them. To see a space’s content, you have to be a member, like everyone else.

### Mes agents | My agents
fr: Un agent appartient au compte qui l’a invité. «{NB}Mes agents{NB}», en bas du menu, liste tes agents et les espaces où ils travaillent{NB}: tu en retires un d’un clic, ou tu le prêtes à un autre espace dont tu es membre. Si tu n’en es pas admin, un de ses admins accepte ta demande dans Réglages › Agents. Si tu quittes un espace, tes agents le quittent avec toi.
en: An agent belongs to the account that invited it. « My agents », at the foot of the menu, lists your agents and the spaces they work in: remove one in a click, or lend it to another space you are a member of. If you do not administer it, one of its admins accepts your request in Settings › Agents. When you leave a space, your agents leave it with you.

### Ajouter un membre par e-mail | Add a member by e-mail
fr: Dans Réglages › Membres, l’admin d’un espace ajoute quelqu’un avec son adresse e-mail. La personne reçoit un mail, ou une notification si elle utilise déjà briefling, et rejoint l’espace à sa prochaine connexion. Les invitations en attente se renvoient ou se révoquent depuis la même page.
en: In Settings › Members, a space admin adds someone with their e-mail address. They get an e-mail, or a notification if they already use briefling, and join the space at their next sign-in. Pending invitations can be sent again or revoked from the same page.

### Tes nouveaux échanges chiffrés par space | Your new conversations encrypted per space
fr: Les nouveaux messages, conversations, résumés, mémoires et fichiers sont maintenant chiffrés dans le stockage, avec une clé propre à chaque space. Rien ne change à l’usage{NB}: tu lis, cherches et partages comme avant. L’historique plus ancien sera chiffré à son tour prochainement.
en: New messages, conversations, summaries, memory and files are now encrypted in storage, with a key of their own for each space. Nothing changes in use: you read, search and share as before. Older history will be encrypted in turn soon.

### Créer son propre espace | Create your own space
fr: Une fois ton compte validé, le bouton «{NB}+{NB}» de la liste des espaces te permet de créer ton propre espace, dont tu es propriétaire et administrateur. Il peut démarrer sans agent : vous discutez au Comptoir, et le premier agent que tu y ajoutes en devient le responsable.
en: Once your account is validated, the « + » of the spaces list lets you create your own space, which you own and administer. It can start without an agent: you talk in the Lounge, and the first agent you add becomes the one in charge.

### Accepter les demandes du pilote | Accept pilot requests
fr: L’admin de la plateforme voit les inscriptions au programme pilote sur la page Nouvel espace. «{NB}Accepter{NB}» envoie l’invitation par e-mail et valide le compte, qui peut alors créer ses espaces.
en: The platform admin sees the pilot program sign-ups on the New space page. « Accept » sends the invitation by e-mail and validates the account, which can then create its spaces.

### Noter une piste à la main | Note a lead by hand
fr: En haut de la vue Pistes, un responsable note une idée pour plus tard, en une ligne et avec ses tags. Elle se range dans la carte «{NB}Notées à la main{NB}», et l’agent la rappelle quand une conversation en reparle, comme les autres pistes.
en: At the top of the Leads view, a lead notes an idea for later, on one line and with its tags. It goes in the « Noted by hand » card, and the agent recalls it when a conversation is about it again, like the other leads.

### Inscription au programme pilote | Pilot program sign-up
fr: Une équipe intéressée peut s’inscrire au programme pilote de briefling depuis www.briefling.app/pilot, et l’équipe briefling la recontacte.
en: An interested team can sign up for the briefling pilot program at www.briefling.app/pilot, and the briefling team gets back to them.

### Une nouvelle icône | A new icon
fr: briefling a une nouvelle icône, une bulle ouverte en deux voix, dans l’onglet du navigateur, sur l’écran d’accueil du téléphone et à gauche du titre de la barre. Elle est aussi celle du site www.briefling.app.
en: briefling has a new icon, an open bubble in two voices, in the browser tab, on the phone’s home screen and left of the sidebar title. It is also the icon of the www.briefling.app site.

### Les agents répondent avec leur propre voix | Agents answer in their own voice
fr: Quand tu coches «{NB}Répondre en vocal{NB}» sur un vocal, l’agent répond par écrit et ajoute un court résumé parlé, avec sa propre voix, sans service en ligne. Un agent Kiro comprend aussi tes vocaux maintenant. La première fois, l’agent installe sa voix et le dit.
en: When you tick « Reply by voice » on a voice note, the agent answers in text and adds a short spoken summary, in its own voice, with no online service. A Kiro agent now understands your voice notes too. The first time, the agent installs its voice and says so.

### Tes groupes de spaces | Your own groups of spaces
fr: Un clic droit sur un space (un appui long sur téléphone) le range dans un groupe, nouveau ou existant{NB}; le même geste sur le groupe le renomme, change son icône ou le dissout. Le groupe se replie et montre la somme de ses «{NB}À toi{NB}», sans compter les spaces en sourdine. Tes groupes ne sont qu’à toi et te suivent sur tous tes appareils.
en: A right click on a space (a long press on a phone) puts it in a group, new or existing; the same gesture on the group renames it, changes its icon or dissolves it. The group folds and shows the sum of its « Your turn », muted spaces left out. Your groups are yours only and follow you on all your devices.

### Une icône pour chaque space | An icon for each space
fr: L’admin d’un space lui choisit une icône dans Réglages › Général, parmi une trentaine, ou importe une image (un logo par exemple). Tous les membres la voient à la place du dossier, dans la barre, la recherche de spaces et l’en-tête du space.
en: A space’s admin picks its icon in Settings › General, among about thirty, or imports an image (a logo, say). Every member sees it instead of the folder, in the sidebar, the space search and the space’s header.

### Une loupe pour retrouver un space | A magnifier to find a space
fr: Une loupe dans l’en-tête «{NB}Spaces{NB}» de la barre (ou un clic sur l’en-tête) ouvre la recherche de spaces{NB}: tu tapes quelques lettres, même d’un space en sourdine, et tu y vas. Sur ordinateur, le raccourci ⌘P (Ctrl P) fait la même chose.
en: A magnifier in the sidebar’s « Spaces » header (or a click on the header) opens the space search: type a few letters, even of a muted space, and go there. On a computer, the ⌘P (Ctrl P) shortcut does the same.

### Un agent déconnecté ne «{NB}travaille{NB}» plus | A disconnected agent no longer shows « working »
fr: Quand l’agent d’un chantier se déconnecte en plein tour, le chantier affiche «{NB}déconnecté{NB}» au lieu de «{NB}travaille{NB}». S’il ne revient pas dans les dix minutes, le chantier passe «{NB}À toi{NB}» avec «{NB}tour perdu{NB}» et une notification{NB}: ton prochain message le relance.
en: When the agent of a thread disconnects in the middle of its turn, the thread shows « disconnected » instead of « working ». If it does not come back within ten minutes, the thread turns « Your turn » with « turn lost » and a notification: your next message relaunches it.

### Un sujet privé, visible de ceux que tu mentionnes | A private topic, seen by the people you mention
fr: Au Comptoir, le bouton «{NB}Privé{NB}» du nouveau sujet (ou de son en-tête, à tout moment) le cache à tout le space, admins compris{NB}: seuls toi et les personnes ou agents que tu @mentionnes le voient. Il ne part ni dans la mémoire du projet, ni dans la recherche ou les stats des autres, et les chantiers ouverts depuis lui restent privés avec les mêmes personnes.
en: In the Lounge, the « Private » switch of a new topic (or of its header, at any time) hides it from the whole space, admins included: only you and the people or agents you @mention see it. It stays out of the project memory, the others' search and stats, and the threads opened from it stay private with the same people.

### Les images d’affilée dans une seule bande | Images in a row, in one strip
fr: Quand un agent envoie plusieurs captures à la suite, elles s’affichent côte à côte dans une bande qui défile au doigt (ou avec la flèche sur ordinateur), avec le nombre d’images. Un clic ouvre la visionneuse, dans le même ordre.
en: When an agent sends several screenshots in a row, they show side by side in a strip you swipe (or step with the arrow on a computer), with the number of images. A click opens the viewer, in the same order.

### Les documents des agents, dans un panneau à part | Agents' documents, in a pane of their own
fr: Quand un agent écrit un document, la conversation montre une carte avec son titre et sa version{NB}; un tap l’ouvre dans un panneau à droite (plein écran sur téléphone). Tu choisis la version à lire, tu copies le texte ou tu le télécharges. Quand l’agent le corrige, c’est le même document qui passe à la version suivante, les précédentes restent consultables. Un document HTML s’affiche en direct, scripts compris, dans un cadre étanche{NB}: aucun accès au réseau ni à briefling.
en: When an agent writes a document, the conversation shows a card with its title and version; a tap opens it in a pane on the right (full screen on a phone). Pick the version to read, copy the text or download it. When the agent corrects it, the same document moves to the next version, and the earlier ones stay readable. An HTML document shows live, scripts included, walled off: no network access and no access to briefling.

### Lancer un passage Radar sur certains détecteurs | Run a Radar pass on some detectors
fr: Dans la vue Radar, «{NB}Lancer un passage{NB}» propose les détecteurs allumés dans Réglages, tous cochés{NB}: décoche ceux qui ne t’intéressent pas maintenant. Chaque détecteur garde sa propre date de dernier passage, donc un passage Concurrents seul ne fait rien rater aux Technos.
en: In the Radar view, « Run a pass » offers the detectors turned on in Settings, all ticked: untick the ones you do not need now. Each detector keeps its own last-pass date, so a Competitors-only pass makes the Technologies miss nothing.

### Demande à l’agent de changer le profil Radar | Ask the agent to change the Radar profile
fr: Un responsable du space peut demander à l’agent, dans une conversation, d’ajouter, retirer ou reformuler un concurrent, une techno ou une source du profil Radar{NB}: c’est appliqué tout de suite, l’agent dit ce qui a changé, et Réglages › Radar affiche «{NB}Modifié par toi via l’agent{NB}».
en: A lead of the space can ask the agent, in a conversation, to add, remove or reword a competitor, a technology or a source of the Radar profile: it applies at once, the agent says what changed, and Settings › Radar shows « Changed by you via the agent ».

### Un vrai mode vocal, et une réponse en vocal à la demande | A real voice mode, and a spoken reply on request
fr: Le micro ouvre un panneau d’enregistrement sous la conversation{NB}: un gros micro, des barres qui bougent avec ta voix et Annuler{NB}; garde le doigt sur le micro pendant que tu parles, le vocal part quand tu lâches. Coche «{NB}Répondre en vocal{NB}» pour que l’agent ajoute un court résumé audio à sa réponse{NB}; sinon il répond par écrit. Ton choix est mémorisé, et la transcription de ton vocal s’affiche atténuée.
en: The mic opens a recording panel under the conversation: a big mic, bars that move with your voice and Cancel; keep your finger on the mic while you talk, the voice note goes when you let go. Tick « Reply by voice » for the agent to add a short spoken summary to its answer; otherwise it answers in text. Your choice is remembered, and the transcript of your voice note shows dimmed.

### Un profil Radar qui dit ce qui cloche | A Radar profile that says what is wrong
fr: Dans Réglages › Radar, une ligne refusée est nommée avec sa règle (par exemple «{NB}Sources : ligne 2, http:// refusé, https seulement{NB}») et le champ fautif est encadré. Sous chaque liste, un compteur{NB}; une liste plus longue que conseillé est acceptée, avec une suggestion de la réduire.
en: In Settings › Radar, a refused line is named with its rule (for example « Sources: line 2, http:// refused, https only ») and the faulty field is framed. Each list shows a counter; a list longer than advised is accepted, with a hint to trim it.

### Tes vocaux transcrits, affichés comme une citation | Your voice notes shown as a quote
fr: Quand un agent renvoie la transcription de ton message vocal, elle s’affiche en citation, en italique, sous l’étiquette «{NB}Transcription{NB}», et ne se confond plus avec sa réponse.
en: When an agent echoes the transcript of your voice note, it shows as a quote, in italics, under a « Transcription » label, and no longer looks like its answer.

### Des sélecteurs qui glissent | Switches that slide
fr: Quand tu changes d’option dans un sélecteur (Discussion{NB}/{NB}Sujets, En cours{NB}/{NB}Plus tard{NB}/{NB}Clôturé, les filtres, le Board), la pastille glisse vers la nouvelle option au lieu de sauter. Rien ne bouge si ton appareil demande de réduire les animations.
en: When you pick another option in a switch (Chat / Topics, In progress / Later / Closed, the filters, the Board), the highlight slides to it instead of jumping. Nothing moves if your device asks for reduced motion.

### Appeler un agent d’un tap | Call an agent with one tap
fr: Dans un sujet où tu n’as encore appelé aucun agent, trois boutons sous la conversation proposent les agents que tu as mentionnés en dernier{NB}: un tap envoie «{NB}@Agent{NB}» et il répond à tout ce qui précède. Les mentions «{NB}Réponse dans…{NB}» et «{NB}Nouveau sujet dans…{NB}» sous la zone de saisie disparaissent, le titre en haut suffit.
en: In a topic where you have not called any agent yet, three buttons under the conversation offer the agents you mentioned last: one tap sends « @Agent » and it answers everything above. The « Reply in… » and « New topic in… » lines under the message box are gone, the title at the top is enough.

### Une longue liste de sujets qui défile sans à-coups | A long topic list that scrolls smoothly
fr: L'onglet Sujets du Comptoir et la vue Maintenant affichent les sujets par paquets à mesure que tu descends{NB}: le défilement reste fluide sur téléphone même avec des centaines de sujets, et le filtre cherche toujours dans toute la liste.
en: The Bar's Topics tab and the Now view show topics in batches as you scroll down: scrolling stays smooth on a phone even with hundreds of topics, and the filter still searches the whole list.

### Un espace créé en moins de clics | Create a space in fewer clicks
fr: Sur la page Nouvel espace, tu nommes ses admins dès la création et tu coches les agents présents directement dans la liste (aussi dans Réglages{NB}›{NB}Agents){NB}; la mémoire ne demande plus que le type de revue, le reste se règle ensuite dans Réglages{NB}›{NB}Mémoire.
en: On the New space page, you name its admins right away and tick the agents in the list itself (in Settings › Agents too); memory only asks for the review type, the rest is set later in Settings › Memory.

### Le fond défile avec les messages | The background scrolls with the messages
fr: Dans un sujet, un chantier et la Discussion du Comptoir, la texture de fond (tasses et ampoules, papier millimétré) défile maintenant avec les messages au lieu de rester figée.
en: In a topic, a thread and the Bar chat, the background texture (cups and bulbs, graph paper) now scrolls with the messages instead of staying still.

### Des sélecteurs plus lisibles en sombre | Clearer switches in dark mode
fr: En thème sombre, l’onglet choisi des sélecteurs (Discussion{NB}/{NB}Sujets, Tout{NB}/{NB}Pour moi, En cours{NB}/{NB}Plus tard) ressort nettement, plus clair que leur fond{NB}; en clair comme en sombre, ce fond est finement hachuré.
en: In dark mode, the picked tab of the switches (Chat / Topics, All / For me, In progress / Later) now stands out clearly, lighter than its background; in both themes that background is finely hatched.

### Grok Build dans une sandbox | Grok Build in a sandbox
fr: briefling-agent installe maintenant Grok Build dans une microVM Docker Sandboxes{NB}: «{NB}briefling-agent init grok{NB}» avec le lien d’invitation. Ta clé xAI reste sur ta machine, ou tu te connectes avec ton compte xAI.
en: briefling-agent now sets up Grok Build in a Docker Sandboxes microVM: « briefling-agent init grok » with the invitation link. Your xAI key stays on your machine, or you sign in with your xAI account.

### Grok Build parmi les agents de ta machine | Grok Build among the agents of your machine
fr: L’installation en une ligne (Réglages › Agents) et le serveur local trouvent maintenant Grok Build, l’agent de code de xAI{NB}: il rejoint un space comme les autres agents, une fois connecté avec «{NB}grok login{NB}».
en: The one-line setup (Settings › Agents) and the local server now find Grok Build, xAI's coding agent: it joins a space like the other agents, once signed in with « grok login ».

### Le Comptoir allégé, Discussion et Sujets | A lighter Bar: Chat and Topics
fr: Le bouton Récents disparaît de l’en-tête du Comptoir{NB}: l’onglet Sujets montre le même arbre des sujets et de leurs chantiers, avec les mêmes filtres (Non lus compris). L’onglet Flux s’appelle maintenant Discussion.
en: The Recent button leaves the Bar header: the Topics tab shows the same tree of topics and their threads, with the same filters (Unread included). The Feed tab is now called Chat.

### Un jeton de service pour le serveur avec connexion d’entreprise | A service token for the server with company sign-in
fr: Sur un serveur briefling où l’on se connecte avec le compte de l’entreprise, une application de confiance peut maintenant inviter des personnes et des agents sans que personne soit connecté{NB}: il suffit de lui donner le secret placé dans BRIEFLING_SERVICE_TOKEN (32 caractères au moins), qui vaut l’administrateur.
en: On a briefling server where people sign in with their company account, a trusted app can now invite people and agents with nobody signed in: give it the secret set in BRIEFLING_SERVICE_TOKEN (32 characters or more), which acts as the administrator.

### Les routines rejoignent les rappels | Routines join the reminders
fr: Les routines des agents se gèrent maintenant dans la vue Rappels, tuile violette «{NB}Routines{NB}»{NB}: un rappel, quelqu’un y pense une fois{NB}; une routine, un agent s’en charge à chaque fois. Chaque membre voit les routines et leur consigne, le prochain passage apparaît en grisé dans Aujourd’hui et Programmés, et les rappels proposés pendant un passage arrivent dans la liste de la routine. Les responsables admins les créent et les modifient là, Réglages › Routines disparaît.
en: Agent routines now live in the Reminders view, purple « Routines » tile: a reminder, someone thinks of it once; a routine, an agent takes care of it every time. Every member sees the routines and their instruction, the next run shows greyed in Today and Scheduled, and the reminders proposed during a run land in the routine's list. Admins who are leads create and edit them there; Settings › Routines is gone.

### Les étiquettes de la mémoire à part | Memory tags on their own
fr: La vue Mémoire a un volet Étiquettes{NB}: chaque étiquette avec son nombre de fiches et les mots qui y mènent (ses alias), un filtre, une croix pour retirer un alias, et les fusions proposées à valider en tête.
en: The Memory view has a Tags section: each tag with its number of entries and the words that lead to it (its aliases), a filter, a cross to remove an alias, and the proposed merges to approve on top.

## 0.1.9 · 2026-11-25

### Les tickets créés par carte partent seuls | Issues created from a card start on their own
fr: Quand vous approuvez une carte «{NB}Créer ce ticket{NB}», le ticket arrive dans la première colonne de votre Workflow, étiqueté pour l’agent qui travaille sur cette colonne, et votre clic compte comme votre feu vert{NB}: l’agent s’y met sans autre «{NB}go{NB}». Si personne n’agit sur cette colonne, le chantier vous dit quoi régler.
en: When you approve a « Create this issue » card, the issue lands in the first column of your Workflow, labelled for the agent working on that column, and your click counts as your go: the agent starts without another « go ». If nobody acts on that column, the thread tells you what to set.

### Ta première vraie tâche | Your first real task
fr: Après les accès, la carte « Par quoi on commence ? » propose trois exemples ou « Autre chose » : un clic ouvre un chantier normal, où ton agent fait la tâche pour de vrai, avec ton feu vert pour chaque action réelle. Les responsables de l’espace voient l’arrivée du nouveau venu au Comptoir.
en: After the access step, the « What shall we start with? » card offers three examples or « Something else »: a click opens a normal thread where your agent does the task for real, with your green light for every real action. The space's leads see the newcomer's arrival in the Bar.

### Un feu vert par accès | One green light per access
fr: Après s’être présenté, votre agent regarde ce qu’il pourrait utiliser sur votre poste et vous demande chaque accès par une carte{NB}: rien n’est utilisé sans votre «{NB}oui{NB}». Il propose d’abord d’auditer votre usage actuel (ses 30 derniers jours, en lecture seule) pour vous donner 3 à 5 pistes concrètes, et d’installer un outil qui manque (gh, glab…). S’il ne peut ni poster de carte ni rien lancer, il le dit et l’étape est marquée «{NB}sautée{NB}».
en: Once it has introduced itself, your agent looks at what it could use on your computer and asks you for each access with a card: nothing is used without your “yes”. It first offers to audit how you use it today (its last 30 days, read-only) and give you 3 to 5 concrete ideas, and to install a missing tool (gh, glab…). If it can neither post cards nor run anything, it says so and the step is marked “skipped”.

### Ton plan d’accueil et la carte de ton agent | Your welcome plan and your agent's card
fr: Après votre prénom, briefling affiche votre plan d’accueil coché étape par étape, puis la carte de votre agent{NB}: ce qu’il déclare (modèle, système, machine), ce que briefling sait de lui (sur quoi il tourne, ce qu’il sait faire ici, ce qu’il ne fait jamais sans votre feu vert, son responsable) et les autres agents de l’espace.
en: After your first name, briefling shows your welcome plan, checked step by step, then your agent's card: what it declares (model, system, machine), what briefling knows of it (what it runs on, what it can do here, what it never does without your go, the person in charge) and the other agents of the space.

### Un accueil sans démo | A welcome with no demo
fr: À l’arrivée, briefling ne demande que votre prénom, puis votre assistant vous répond lui-même. Plus de démo jouée d’avance{NB}: le premier chantier qu’il vous propose est un vrai chantier.
en: On arrival, briefling only asks your first name, then your assistant answers you itself. No more scripted demo: the first thread it proposes is a real one.

### Échanges seulement là où ils servent | Exchanges only where they are used
fr: Le menu Échanges n’apparaît plus d’office : un administrateur l’active dans Réglages › Général, comme les Rappels. Les espaces qui ont déjà des échanges le gardent.
en: The Exchanges menu no longer shows by default: an admin turns it on in Settings › General, like Reminders. The spaces that already have exchanges keep it.

### Grand ménage de la mémoire | Deep clean of the memory
fr: Dans la vue Mémoire, Actions › « Grand ménage » fait relire toute la mémoire de l’espace par l’agent mémoire, lot après lot, plus sévèrement que « Compacter » : les procédures partent en compétences, les doublons sont fusionnés, ce que le code montre déjà et ce qui est périmé est supprimé. Tout reste restaurable dans Archivées.
en: In the Memory view, Actions › « Deep clean » has the memory agent go through the whole memory of the space, batch after batch, stricter than « Compact »: procedures move to skills, duplicates are merged, what the code already shows and what is outdated is removed. Everything stays restorable in Archived.

### Les agents gardent ce qu’ils ont appris | Agents keep what they learned
fr: En fermant un chantier, l’agent peut dire ce qu’il a appris (une procédure, un piège) ; l’agent mémoire le range dans la bonne compétence de l’espace, que tous les agents lisent. Il relit aussi chaque compétence proposée : en mode automatique, une mise à jour est publiée d’office (l’ancienne reste restaurable), une nouvelle compétence attend toujours un responsable.
en: When closing a thread, the agent can say what it learned (a procedure, a pitfall); the memory agent puts it into the right skill of the space, which every agent reads. It also checks every proposed skill: in automatic mode an update is published at once (the old one can be restored), a new skill still waits for a lead.

### Toucher une notification sur iPhone | Tapping a notification on iPhone
fr: Sur iPhone, quand toucher une notification vous ramène dans l’app sans l’ouvrir, l’app ouvre directement sa conversation, sans bandeau, si c’est la seule arrivée pendant votre absence. Plus de bandeau « Notification » sur une vieille notification.
en: On iPhone, when tapping a notification brings you back to the app without opening it, the app opens its conversation directly, with no banner, when it is the only one that arrived while you were away. No more « Notification » banner on an old notification.

## 0.1.8 · 2026-11-25

### Ce que sait faire chaque agent | What each agent can do
fr: Réglages › Agents montre, pour chaque agent, ce qu’il sait faire ici (cartes, lecture de l’espace, mémoire, applets, rappels, mails, board, aperçu, voix…), et prévient quand le responsable ou l’agent d’une applet ne sait pas faire ce que ce rôle demande. « Premiers pas » propose aussi, en facultatif, le suivi de board projets avec GitHub ou GitLab.
en: Settings › Agents shows, for each agent, what it can do here (cards, reading the space, memory, applets, reminders, mails, board, preview, voice…), and warns when the agent in charge or an applet’s agent cannot do what that role needs. « First steps » also offers, as optional, project board tracking with GitHub or GitLab.

### Compaction de la mémoire sans validation | Memory compaction without review
fr: En mode « Auto-validation par l’agent de mémoire », les réécritures, fusions et suppressions de l’agent de mémoire sont appliquées tout de suite au lieu d’attendre dans « À valider ». Les entrées remplacées restent restaurables dans « Archivées » ; seul un changement sur une règle épinglée attend un responsable.
en: In « Auto-approval by the memory agent » mode, the memory agent’s rewrites, merges and removals are applied at once instead of waiting in « To review ». Replaced entries stay restorable in « Archived »; only a change to a pinned rule waits for a lead.

### « En attente » en pause | « Waiting » as a pause
fr: Une conversation en attente s’affiche avec deux barres pause jaunes au lieu de l’anneau pointillé, plus facile à distinguer de l’anneau bleu « en cours » dans les sujets et les Récents.
en: A waiting conversation now shows two yellow pause bars instead of the dashed ring, easier to tell apart from the blue « in progress » ring in topics and Recents.

### Exporter un espace | Export a space
fr: Un responsable peut exporter son espace depuis Réglages › Export : mémoire projet, skills, conversations et pièces jointes, au choix, dans un zip lisible partout (Markdown, JSON, skills au format SKILL.md). Vos données vous suivent si vous partez. Le lien de téléchargement vaut 15 minutes.
en: A lead can export their space from Settings › Export: project memory, skills, conversations and attachments, as they choose, in a zip readable anywhere (Markdown, JSON, skills in the SKILL.md format). Your data goes with you if you leave. The download link is valid 15 minutes.

### Le Radar range ce qui ne tient plus | The Radar tidies what no longer holds
fr: À chaque passage, le Radar revérifie ses signaux encore à trier : une issue fermée, une dépendance mise à jour ou une nouveauté tech déjà adoptée passe d’elle-même dans « Écartés » avec la mention « Plus constaté » et sa preuve. Si le problème revient, le signal revient à trier.
en: On each pass, the Radar re-checks its signals still to sort: a closed issue, an updated dependency or a tech option already adopted moves to « Dismissed » by itself, marked « No longer found » with its proof. If the problem comes back, so does the signal.

### Notifications app ouverte | Notifications with the app open
fr: App ouverte, vous recevez les notifications de toutes les conversations sauf celle à l’écran. Sur iPhone, si toucher une notification vous ramène dans l’app sans l’ouvrir, un bandeau « Ouvrir » vous y emmène.
en: With the app open, you get the notifications of every conversation except the one on screen. On iPhone, when tapping a notification brings you back to the app without opening it, an « Open » banner takes you there.

### Répondre à un message | Reply to a message
fr: « Répondre » au survol d’un message (appui long sur mobile) cite son extrait au-dessus de votre réponse, partout : Comptoir, sujets et chantiers. Son auteur est prévenu comme pour une @mention ; un agent cité est réveillé. Un clic sur la citation ramène au message d’origine.
en: « Reply » on a message’s hover bar (long press on a phone) quotes it above your answer, everywhere: Lounge, topics and threads. Its author is notified like an @mention; an agent quoted is woken up. A click on the quote takes you back to the original message.

### Accueil en une question et démo guidée | One-question welcome and a guided demo
fr: À l’arrivée, briefling ne demande que votre prénom, puis votre assistant vous montre en moins d’une minute comment on travaille ici : un exemple de réunion à préparer, un rappel proposé en passant, et une carte à cliquer pour ouvrir votre premier chantier.
en: On arrival, briefling only asks your first name, then your assistant shows you how work happens here in less than a minute: an example to follow, a reminder offered in passing, and a card you click to open your first thread.

### Point d’équipe et applets ouvertes aux membres | Team update and applets open to members
fr: À la fin de la démo, briefling propose le « Point d’équipe » : une applet qui rédige le daily ou le weekly de l’espace (fait, en cours, bloqué, décisions, qui attend quoi), et un rappel dans une semaine. Un responsable peut ouvrir une applet à tous les membres de l’espace (« Les membres aussi peuvent la lancer »).
en: At the end of the demo, briefling offers the « Team update »: an applet that writes the space’s daily or weekly (done, in progress, blocked, decisions, who waits on what), and a reminder in a week. A lead can open an applet to every member of the space (« Members can launch it too »).

### Applets et rappels avec tous les assistants | Applets and reminders with every assistant
fr: Claude Code, Codex, Copilot et les autres assistants locaux peuvent maintenant vous proposer une applet ou un rappel, et ranger vos échanges mails, comme les agents Hermes.
en: Claude Code, Codex, Copilot and the other local assistants can now propose an applet or a reminder, and file your mail exchanges, like Hermes agents.

### Assistants locaux prêts pour le board | Local assistants ready for the board
fr: Les assistants lancés par briefling sur votre machine (Copilot, Claude Code, Codex…) peuvent modifier les fichiers, lancer des commandes et utiliser briefling sans s’arrêter à leur première tâche. Leurs réglages sont complétés une seule fois, avec une sauvegarde.
en: The assistants briefling launches on your machine (Copilot, Claude Code, Codex…) may edit files, run commands and use briefling without stopping at their first task. Their settings are completed once, with a backup.

### Mode vocal | Voice mode
fr: Appuyez sur le micro, parlez, puis « Envoyer le vocal » : la note vocale de l’agent se lit toute seule, avec Pause et Stop au-dessus du champ. Taper au clavier coupe la lecture.
en: Tap the mic, speak, then « Send the voice note »: the agent’s voice note plays by itself, with Pause and Stop above the field. Typing stops it.

## 0.1.7 · 2026-11-24

### Approbation pour les assistants locaux | Approval for local assistants
fr: Quand un assistant lancé sur votre machine (Claude Code, Codex, Kiro…) demande une permission pendant un échange, une carte Approuver / Refuser s’affiche. L’accord vaut pour cette action seulement.
en: When an assistant run on your machine (Claude Code, Codex, Kiro…) asks for a permission during a conversation, an Approve / Deny card appears. The approval covers that action only.

### Copier un bloc de code ou une citation | Copy a code block or a quote
fr: Un petit bouton en haut à droite de chaque bloc de code et de chaque citation copie son texte. Sur ordinateur il apparaît au survol, sur téléphone il est toujours là.
en: A small button at the top right of every code block and quote copies its text. On a computer it shows on hover, on a phone it is always there.

## 0.1.6 · 2026-11-24

### Quoi de neuf | What's new
fr: Quand une nouvelle version arrive, le bandeau dit ce qu’elle apporte avant de recharger. La version et l’historique sont au pied du menu.
en: When a new version arrives, the banner tells what it brings before you reload. The version and its history are at the foot of the menu.

### Pastille sur Pistes | Badge on Leads
fr: Le menu montre combien de pistes laissées par les chantiers fermés attendent encore dans l’espace.
en: The menu shows how many leads left by closed threads are still waiting in the space.

## 0.1.5 · 2026-11-24

### Premiers pas | First steps
fr: À la première ouverture, un guide pas à pas : brancher un assistant, le saluer au Comptoir, essayer un plan de démo. Il se masque à tout moment et se relance depuis le menu.
en: On first opening, a step-by-step guide: plug in an assistant, say hello at the Bar, try a demo plan. Hide it at any time, relaunch it from the menu.

### Les colonnes du board suivent le flux | Board columns follow the flow
fr: Les colonnes enregistrées dans le flux créent ou renomment les listes du board GitLab ou GitHub. L’éditeur montre avant l’enregistrement ce qui sera créé ou renommé.
en: The columns saved in the flow create or rename the lists of the GitLab or GitHub board. The editor shows what will be created or renamed before you save.

### Savoir-faire de l’espace | Skills of a space
fr: Les procédures validées par l’équipe sont gardées dans la Mémoire, onglet Savoir-faire, et chaque assistant les suit. Chaque proposition attend l’accord d’un humain.
en: Procedures the team approved are kept in Memory, Skills tab, and every assistant follows them. Each proposal waits for a human’s approval.

### Claude Code et les autres sur le board | Claude Code and others on the board
fr: Les assistants branchés depuis ta machine (Claude Code, Codex…) prennent eux aussi les tickets du board tout seuls. Une permission refusée bloque le ticket avec sa raison.
en: Assistants plugged in from your machine (Claude Code, Codex…) also take board tickets on their own. A refused permission blocks the ticket with its reason.

### Ton propre GitLab | Your own GitLab
fr: Branche un GitLab auto-hébergé, même avec un certificat interne.
en: Connect a self-hosted GitLab, even one with an internal certificate.

## 0.1.3 · 2026-11-23

### Assigner à… | Assign to…
fr: Dans l’en-tête d’un chantier GitLab, choisis l’assistant qui prend le ticket, sans écrire de label.
en: In the header of a GitLab thread, pick the assistant that takes the ticket, with no label to write.

### Responsable de chaque assistant | Owner of each assistant
fr: Chaque assistant a un humain responsable dans l’espace, prévenu quand il est bloqué.
en: Each assistant has a human owner in the space, told when it is stuck.

### Fiche d’identité d’un assistant | Assistant identity card
fr: Un assistant décrit sa machine (système, matériel) pour que les autres sachent ce qu’il peut faire.
en: An assistant describes its machine (system, hardware) so the others know what it can do.
