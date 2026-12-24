# BLANCHARD AI — Spécification de Sécurité Firestore

## 1. Invariants de Données
1. **Isolation stricte par utilisateur** : Chaque document dans `/users/{userId}`, `/conversations/{conversationId}` et `/conversations/{conversationId}/messages/{messageId}` appartient exclusivement à `ownerId == request.auth.uid`.
2. **Zéro PII stockée dans Firestore** : Les préférences utilisateur ne contiennent ni email, ni téléphone, ni adresse.
3. **Master Gate relationnel** : La création ou lecture directe d'un message vérifie l'existence et l'appartenance de la conversation parente (`/conversations/{conversationId}`).
4. **Intégrité temporelle et immuabilité** : `createdAt` et `updatedAt` exigent `request.time`. Les champs `ownerId`, `conversationId` et `createdAt` sont immuables après création.
5. **Rejet des champs fantômes** : `keys().hasAll(...) && keys().hasOnly(...)` à la création et `affectedKeys().hasOnly(...)` à la mise à jour.
6. **Requêtes list sécurisées** : Chaque règle `allow list` évalue `resource.data.ownerId == request.auth.uid`.

## 2. Payloads Adversariaux (« Dirty Dozen »)
1. **Usurpation d'identité (create conversation)** : `ownerId` défini sur `"autre-uid"` différent de `request.auth.uid`. → `PERMISSION_DENIED`
2. **Champ fantôme (create conversation)** : ajout de `isAdmin: true`. → `PERMISSION_DENIED`
3. **Horodatage falsifié (create conversation)** : `createdAt` fixé côté client au lieu de `request.time`. → `PERMISSION_DENIED`
4. **ID empoisonné (create conversation)** : `conversationId` contenant des espaces ou > 128 caractères. → `PERMISSION_DENIED`
5. **Lecture croisée (get conversation)** : utilisateur B tentant de lire la conversation de l'utilisateur A. → `PERMISSION_DENIED`
6. **List sans filtre (list conversations)** : requête `collection('conversations')` sans `where('ownerId', '==', uid)`. → `PERMISSION_DENIED`
7. **Mutation d'ownerId (update conversation)** : tentative de transférer `ownerId` à un autre utilisateur. → `PERMISSION_DENIED`
8. **Dépassement de taille (create message)** : `content` > 32 000 caractères. → `PERMISSION_DENIED`
9. **Parent orphelin (create message)** : `conversationId` inexistant ou appartenant à un autre utilisateur. → `PERMISSION_DENIED`
10. **Incohérence chemin/corps (create message)** : `data.conversationId` différent du segment `{conversationId}` du chemin. → `PERMISSION_DENIED`
11. **Modification interdite de message (update message)** : altération du champ `content` ou `role` d'un message archivé. → `PERMISSION_DENIED`
12. **Écriture sans email vérifié** : utilisateur dont `request.auth.token.email_verified == false`. → `PERMISSION_DENIED`
