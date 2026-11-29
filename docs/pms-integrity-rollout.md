# PMS: rollout sicurezza, disponibilità e backup

## Sequenza
1. Test e build sulla PR; non usare dati ospiti reali in ambienti di prova.
2. Distribuire il codice, verificare /api/public-calendar e /api/check-availability con una richiesta senza autenticazione.
3. Distribuire le regole Firestore del repository sul progetto Firebase gelone-lungomare-pms con un account autorizzato. Verificare che una lettura anonima di nights sia negata, mentre l'amministratore e le API server funzionino. Il deploy Vercel NON distribuisce queste regole.
4. Verificare sul database l'integrità delle notti e le eventuali prenotazioni precedenti prive di lock. Non correggere automaticamente conflitti storici.
5. Predisporre un bucket GCS privato, separato dal sito pubblico, con uniform bucket-level access e public access prevention enforced; verificare costi e permessi del service account esistente. Configurare PMS_BACKUP_BUCKET in Vercel Production. Non salvare credenziali nel repository. L'automazione resta inattiva senza questa variabile.
6. Eseguire il cron autenticato con mode=backup e verificare ok=true, verified=true, conteggi e presenza dell'oggetto. Nessun dato degli ospiti deve comparire nei log o in URL pubblici.
7. Scaricare l'archivio mediante account autorizzato. Verificare con node scripts/pms-backup-restore.mjs archivio.json.gz --verify. Avviare un emulatore Firestore locale vuoto e ripetere con --restore-emulator. Verificare i conteggi e le disponibilità ripristinate. Il tool rifiuta di scrivere su produzione.
8. Definire retention e una copia indipendente secondo esigenze e costi. Il backup copre le collezioni PMS principali, non Firebase Auth, file media, configurazioni Vercel o subcollection non censite.

## Limiti
I portali esterni iCal non sono real-time. I controlli atomici sulle notti riducono i conflitti tra i writer PMS ma non possono garantire assenza di overbooking esterno o correggere lock legacy mancanti. Il backup non è certificato finché non esiste un oggetto verificato e un ripristino isolato riuscito. I dati storici nelle notti diventano privati con il rilascio delle regole; non cancellarli indiscriminatamente.
