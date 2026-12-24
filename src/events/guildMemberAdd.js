const { EmbedBuilder } = require('discord.js');
const { generateBanner } = require('../utils/profileBannerGenerater');
const { MEMBER_ROLE_ID } = require('../../config.json');


module.exports = {
    name: 'guildMemberAdd',
    async execute(member) {

        // Add Member role first so welcome errors can't block it.
        const memberRole = member.guild.roles.cache.get(MEMBER_ROLE_ID);
        if (!memberRole) {
            console.warn(`Member role ${MEMBER_ROLE_ID} not found in guild ${member.guild.id}; skipping role assignment.`);
        } else {
            try {
                await member.roles.add(memberRole);
            } catch (error) {
                console.error('Error adding member role:', error);
            }
        }

        // Send to system chanel.
        const channel = member.guild.channels.cache.find(ch => ch.id == member.guild.systemChannelId);
        if (!channel || typeof channel.send !== 'function') {
            console.warn(`No sendable system channel in guild ${member.guild.id}; skipping welcome message.`);
            return;
        }

        try {
            const guildIcon = member.guild.iconURL();
            const author = guildIcon
                ? { name: `${member.guild.name}`, iconURL: guildIcon }
                : { name: `${member.guild.name}` };

            const label = new EmbedBuilder()
                .setColor(0xf9c6cf)
                .setTitle(`Welcome to ${member.guild.name}`)
                .setAuthor(author)
                .setDescription(`ยินดีต้อนรับ ${member.user.tag} สู่ ${member.guild.name}`)
                .addFields(
                    { name: '✿ User ↷', value: `<@${member.id}>`, inline: true },
                    { name: '✿ Member Count ↷', value: `${member.guild.memberCount}`, inline: true },
                )
                .setTimestamp();

            await channel.send({ embeds: [label] });
        } catch (error) {
            console.error('Error sending welcome embed:', error);
        }

        try {
            const buffer = await generateBanner(member.displayAvatarURL());
            if (Buffer.isBuffer(buffer) && buffer.length > 0) {
                await channel.send({ files: [buffer] });
            } else {
                console.warn('Welcome banner is empty; skipping attachment.');
            }
        } catch (error) {
            console.error('Error sending welcome banner:', error);
        }
    },
};
