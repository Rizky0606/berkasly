export async function seedOwner(database, credentials) {
    await database.user.upsert({
        where: { email: credentials.email },
        create: {
            email: credentials.email,
            passwordHash: credentials.passwordHash
        },
        update: {
            passwordHash: credentials.passwordHash
        }
    });
}
