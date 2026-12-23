// This is just an example,
// so you can safely delete all default props below

export default {
  agree: "D'accord",
  chat: {
    donationMessage:
      'Finney est une messagerie eCash expérimentale axée sur la confidentialité, dérivée du projet Stamp original.',
  },
  chatInput: {
    send: 'Envoyer le message',
    reviewPaidMessage: 'Vérifier le message payant',
    paymentDetails:
      'Destinataire : {recipient}\nTimbre : {stamp}\nFrais de minage : {fee}\nTotal : {total}',
    confirmSend: 'Envoyer',
    reviewOfflineFee: 'Vérifier les frais hors ligne',
    reviewVmReply: 'Vérifier la réponse signée de la VM',
    manageVmDrive: 'Livraison à la VM hors ligne',
    vmConnected: 'Le disque de livraison est disponible dans la VM hors ligne.',
    vmRestored: 'Disque d’origine restauré. Livraison hors ligne arrêtée.',
    vmDriveUnavailable:
      'Impossible de mettre à jour le lecteur de la VM. Vérifiez la VM et son disque.',
    vmReplySubmitted:
      'Le réseau de test a accepté la transaction {txid}. Finney vérifiera sa confirmation lorsque ce portefeuille est ouvert.',
    vmReplyConfirmed: 'Le réseau de test a confirmé la transaction {txid}.',
    vmReplySubmissionUnknown:
      'Le paiement de la réponse a peut-être atteint le réseau de test. Finney a enregistré la transaction {txid} et vérifiera sa confirmation tant que ce portefeuille sera ouvert. Vous pouvez fermer cette fenêtre.',
    vmReplyUnavailable:
      'Vérifiez le contact associé, le code signé dans la VM hors ligne et la connexion de l’hôte au réseau de test.',
    offlineFeeDetails:
      'Timbre de {stamp} pour {recipient}. Frais de minage : {fee}. Total : {total}.',
    offlineFeeNote:
      'Fermer conserve votre brouillon. L’hôte vérifiera encore les entrées sélectionnées et les frais avant l’envoi.',
    showHostReviewCode: 'Afficher le code signé',
    hostReviewCode: 'Paiement signé à vérifier sur l’hôte',
    hostReviewNote:
      'Le code contient le paiement signé. Toute personne qui le lit peut soumettre cette transaction.',
    offlineFeeUnavailable:
      'Utilisez le dernier disque de fonds du portefeuille jumelé, puis vérifiez les frais de nouveau.',
    reviewTransaction: 'Identifiant de transaction {id}',
    insufficientFunds:
      'Votre solde disponible doit couvrir le timbre et les frais de transaction.',
    preparationFailed:
      'Finney n’a pas pu préparer ce paiement. Votre brouillon est toujours là.',
    giveLotusSecretly: 'Donner des XEC discrètement',
    attachImage: 'Attacher une image',
    placeHolder: 'Ecrire un message...',
    emojiPickerTitle: 'Choisir un emoji',
    stampPrice: 'Prix du timbre',
  },
  chatList: {
    noContactMessage: 'Add contacts from the drawer above...', //----
    balance: 'Crédit',
    directMessages: 'Messages privés',
  },
  chatMessage: {
    openNavigation: 'Ouvrir la navigation',
    contactDetails: 'Détails du contact',
    openOriginal: 'Aller au message d’origine',
    originalUnavailable: 'Message d’origine indisponible',
    you: 'Vous',
    sending: 'Envoi en cours…',
    receivedStampPending: 'Reçu · en attente de confirmation du timbre',
    pairedHostReceipt: 'Paiement vérifié par l’hôte associé',
    noPayloadFound: 'Impossible de trouver les données pour ce message',
    sendFailed: 'Échec de l’envoi',
    historyPending: 'Message livré, historique en attente',
    deliveryPending: 'Paiement effectué, livraison en attente',
    submissionUnknown: 'Statut de l’envoi non confirmé',
  },
  chatRightDrawer: {
    stampPrice: 'Prix du timbre',
    sendLotus: 'Envoyer des XEC',
    notifications: 'Notifications',
  },
  sendLotusDialog: {
    sendLotusTo: 'Envoyer des XEC à',
    amountHint: 'Combien de XEC voulez vous transmettre.',
    amountPlaceholder: 'Entrez le nombre de XEC...',
    memoHint: 'Ajouter un mémo au paiement.',
    memoPlaceholder: 'Entrez le texte...',
    sendBtnLabel: 'Envoyer',
    cancelBtnLabel: 'Annuler',
  },
  sendFileDialog: {
    sendFile: 'Envoyer un fichier',
    captionHint: 'Attacher un memo au fichier.',
    captionPlaceholder: 'Entrez le texte...',
    sendBtnLabel: 'Envoyer',
    cancelBtnLabel: 'Annuler',
    imageLimit: 'Choisissez une image de {maxSize} Mio ou moins',
    imageReadFailed: 'Impossible de lire l’image',
  },
  topicDrawer: {
    offering: 'Offre:',
    filter: 'Filtrer:',
  },
  setup: {
    loginOrSignUp: 'Connexion/Inscription',
    welcome: 'Bienvenue',
    welcomeToStampChat: 'Finney - Bienvenue !',
    eulaDisclaimer:
      'Ce logiciel est un prototype qui peut perdre vos fonds. Gardez les sommes importantes en XEC dans des logiciels plus mature.',
    eulaYouUnderstand:
      'En cliquant sur "Accepter", vous comprenez que ce logiciel est fourni "Tel quel", sans garantie d\'aucune sorte, explicite ou implicite, y compris, mais sans s\'y limiter, les garanties de qualité marchande, d\'adéquation à un usage particulier et de non-contrefaçon.',
    setupWallet: 'Setup de votre compte', //---- 'Character Setup'
    eula: 'Contrat de licence',
    deposit: 'Deposer des XEC',
    settings: 'Paramètres',
    back: 'Retour',
    seedWarning:
      'Ne perdez jamais votre phrase de passe car vous ne seriez plus en mesure de récupérer ce compte.',
    searchingRelay: 'Recherche des relais...',
    networkErrorRelayDied: 'Erreur réseau: Le serveur relais ne réponds plus.',
    networkErrorRelayUnexpected:
      'Erreur réseau: Le serveur a généré une erreur inattendue.',
    requestingPayment: 'En attente de paiement...', //?
    sendingPayment: 'Envoi du paiement...',
    uploadingMetaData: 'Téléchargement des metadonnées...',
    openingInbox: 'Ouverture de la boite de réception...',
    profileImageLargeError:
      "L'image de votre avatar est trop volumineuse, choisissez en une plus petite.",
    continue: 'Continuer',
    finish: 'Finir',
    generatingWallet: 'Generation de votre wallet...',
    gatheringBalances: 'Récupération du solde...',
    watchingWallet: 'Surveillance du wallet...', //?
    searchingExistingMetaData: 'Recherche des métadonnées dans le registre...',
    errorContactRegistry: 'Impossible de se connecter au registre',
    accountSetupNext: 'Suivant',
    depositStepNext: 'Suivant',
  },
  accountStep: {
    newAccount: 'Nouveau compte',
    importAccount: 'Importer un compte',
  },
  newContactDialog: {
    openFile: 'Ouvrir un fichier de contact Finney',
    invalidFile: 'Finney n’a pas pu vérifier ce fichier de contact.',
    pairOfflineInbox: 'Associer la boîte de réception hors ligne à ce contact',
    scanOfflineContact: 'Scanner le contact de la VM hors ligne',
    pairAndDeliverContact: 'Associer et transmettre mon contact',
    scanContactFailed:
      'Impossible de lire un contact public signé. Réveillez l’écran de la VM, affichez le code de contact et réessayez.',
    contactDelivered:
      'Association enregistrée et contact public transmis au disque de la VM. Rouvrez Finney pour accéder à la conversation associée.',
    contactDeliveryPending:
      'Association enregistrée. Rouvrez Finney et vérifiez la livraison à la VM hors ligne dans cette conversation.',
    pairAsHost: 'Associer ce portefeuille comme hôte en ligne',
    hostPairSaved:
      'Association enregistrée. Rouvrez ce portefeuille pour préparer les messages payants pour le contact hors ligne.',
    pairSaved:
      'Boîte de réception enregistrée. Rouvrez le portefeuille pour recevoir les messages.',
    pairError:
      'Finney n’a pas pu enregistrer cette boîte de réception hors ligne.',
    newContact: 'Nouveau contact',
    enterBitcoinCashAddress: 'Entrez une adresse XEC...',
    notFound: 'Non trouvé',
  },
  newTopicDialog: {
    newTopic: 'Créer un nouveau topic',
    enterTopic: 'Entrez le nom du topic...',
    topicNameMinLength: 'Minimum 3 caractères',
    topicNameRules:
      'Seuls sont autorisés les caractères alphanumériques et les points',
    add: 'Ajouter',
    cancel: 'Annuler',
  },
  SettingPanel: {
    newContact: 'Nouveau contact',
    contacts: 'Contacts',
    sendBitcoinCash: 'Envoyer des XEC',
    recieveBitcoinCash: 'Reçevoir des XEC',
    profile: 'Profil',
    settings: 'Configuration',
    wipeAndSave: 'Consolidation du portefeuille',
    changeLog: 'Changelog',
    showSeed: 'Montrer la phrase de passe',
  },
  receiveBitcoinDialog: {
    receive: 'Recevoir des XEC',
    testnet: 'Réseau de test eCash',
    mainnet: 'Réseau principal eCash',
    address: 'Adresse de réception',
    copy: 'Copier l’adresse',
    copyFailed:
      'Échec de la copie. Sélectionnez et copiez l’adresse manuellement.',
    unavailable: 'L’adresse de réception de ce portefeuille est indisponible.',
    savedBalance: 'Solde enregistré · en attente de mise à jour par le réseau',
    pairedFunds: 'Fonds non dépensés observés par l’hôte au bloc {height}',
    pairedBreakdown:
      'Adresse de réception {receiving} · monnaie rendue {change} · timbres reçus {stamps} XEC de test',
    pairedCoverage:
      '{count} sorties non dépensées du portefeuille sur l’adresse de réception et {transfers} paiements jumelés. Observation du {time}.',
    offlineSpendable:
      'Le solde actuellement disponible nécessite une vérification en ligne.',
    pairedUnavailable:
      'Les fonds jumelés seront disponibles après vérification du relevé et de l’historique du portefeuille.',
    addressFunds: 'Adresse de réception uniquement',
    fundingFile: 'Vérifier un relevé du réseau de test pour cette adresse',
    fundingError:
      'Impossible de vérifier ce fichier pour cette adresse de réception.',
    fundingContext:
      'Sorties signalées par l’hôte au bloc {height} le {time} : {count}.',
    fundingFreshness:
      'Vérifiez de nouveau sur l’hôte avant de payer. Une sortie peut avoir été dépensée depuis ce relevé.',
    walletStatus: 'Etat du wallet',
    addressCopied: 'Adresse copiée dans le presse papier',
  },
  sendAddressDialog: {
    sendToAddress: "Envoyer vers l'adresse",
    enterBitcoinCashAddress: "Saisissez l'adresse de destination...",
    enterAmount: 'Saisissez le montant (XEC)',
    cancel: 'Annuler',
    send: 'Envoyer',
  },
  contactBookDialog: {
    contacts: 'Contacts',
    search: 'Recherche...',
  },
  contactItem: {
    address: 'Adresse',
    inboxPrice: 'Prix du timbre', //?Inbox Price
    notFound: 'Non trouvé',
  },
  settings: {
    appearance: 'Apparence',
    networking: 'Réseau',
    contactRefreshInterval:
      'Fréquence de rafraîchissement des contacts (minutes)',
    contactRefreshIntervalHint:
      'Intervalle entre mise à jour des contacts (minutes)', //? Interval between contact updates (minutes)
    darkMode: 'Mode Nuit/Sombre',
    saveSettings: 'Enregistrer',
    cancelSettings: 'Annuler',
    languageSelectorCaption: 'Langue',
  },
  profile: {
    name: 'Pseudonyme',
    seedEntry: 'Phrase de passe',
    importSeed: 'Rappel des mémoires perdues', //? Recover past memories
    invalidSeed: 'Phrase de passe invalide...',
    nameHint: 'Identifiant tel que vu par vos correspondants',
    enterSeed: 'Entrez votre phrase de passe...',
    pleaseType: "Soyez plus créatif, s'il vous plait",
    bio: 'Biographie',
    bioHint: 'Courte biographie telle que vue par vos correspondants',
    uploadAvatar: 'Télécharger un avatar',
  },
  clearHistoryDialog: {
    cancel: 'Annuler',
    clear: 'Clear',
    message:
      "Êtes-vous sûr de vouloir effacer tout l'historique des discussions avec",
  },
  deleteChatDialog: {
    cancel: 'Annuler',
    delete: 'Effacer',
    message:
      "Êtes-vous sûr de vouloir effacer tout l'historique des discussions avec",
  },
  deleteMessageDialog: {
    cancel: 'Annuler',
    delete: 'Effacer',
    message: 'Etes vous sûr de vouloir effacer ce message ?',
  },

  profileDialog: {
    shareContact: 'Partager le contact public',
    publicContact: 'Contact public de messagerie',
    saveContact: 'Enregistrer le contact',
    contactFileOnly:
      'Enregistrez ce contact dans un fichier. Son profil est trop volumineux pour un seul code QR.',
    shareFailed: 'Finney n’a pas pu vérifier votre contact publié.',
    saveFailed: 'Finney n’a pas pu enregistrer le fichier de contact.',
    cancel: 'Annuler',
    update: 'Mettre à jour',
    avatarTooLarge:
      "L'image de votre avatar est trop volumineuse, choisissez en une plus petite.",
    unableContactRelay: 'Impossible de contacter le serveur-relai.',
    pushingProfile: 'Envoi du nouveau profil..',
    profile: 'Profil',
  },
  wipeWallet: {
    warning: 'ATTENTION!',
    warningMsg:
      'Cette opération va effacer tous les messages du serveur et consolider les fonds associés dans votre wallet (celui dont vous avez la phrase de passe)',
    cannotBeUndone: 'Cette opération ne peut pas être annulée !',
    cancel: 'Annuler',
    wipe: 'Effacer tout le contenu distant', //?Wipe All Remote Content
    spinnerText: 'Effacer tous les messages',
  },
  seedPhraseDialog: {
    seedPhrase: 'Phrase de passe',
  },
  transactionDialog: {
    backingTransactions: 'Transactions',
    showDeliveryCode: 'Afficher le code de livraison chiffré',
    encryptedDeliveryCode: 'Message chiffré et timbre payé',
    deliveryUnavailable: 'Aucun code de livraison vérifié pour ce message.',
    deliveryTooLong: 'Ce message chiffré est trop long pour un seul code.',
    txId: 'Transaction ID',
    txType: 'Type',
    txAddress: 'Adresse',
    txAmount: 'Montant',
  },
  close: 'Fermer',
  invalidXecAmount:
    'Saisissez un montant en XEC avec deux décimales au maximum',
}
